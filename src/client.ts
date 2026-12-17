// The Client's fixed protocol behaviour: discovery, the operator's requests, and its belief
// about each function (beliefs.ts holds the PAYLOAD_STATE belief model).
import { type Report, type StateBelief, observe, view } from './beliefs.ts';
import { type Estimate, PROBE_MS, type Reading, estimate, estimated, utcUsec } from './clock.ts';
import { type Fields, display, endpoint, named, values } from './codec.ts';
import type { Io, Party } from './engine.ts';
import { type Operation, stopOf, traitsOf } from './lifecycle.ts';
import { mavlink20 } from './mavlink.ts';
import type { ClientAction, ClientDecl, ReportCommand } from './project.ts';
import { MANIFEST_SHA256 } from './release.ts';
import { shownWith } from './protective.ts';
import { RULES } from './rules.ts';

export interface ManagerBelief {
  manifest: 'supported' | 'unsupported' | 'unknown';
  catalogue?: string;
  /** The Client's time basis for this manager's reports and for its requests to it. */
  time: 'trusted UTC' | 'TIMESYNC estimate' | 'no usable basis';
  /** Keyed by `payload_id/function_id`. */
  functions: Record<string, FunctionBelief>;
  /** The Client's own operation requests to this manager, keyed by request_id, with the latest status it accepted. */
  requests: Record<string, { operation: string; function: string; stage: string; result: string; preempting?: string }>;
  /** The operator's actions the Client did not send, because without a supported manifest it may send only a generic stop. */
  withheld?: string[];
}
export interface FunctionBelief {
  instanceEpoch: string;
  // Without a supported manifest, descriptorRevision, type, category and activationPattern are not read and are
  // absent, and capabilityFlags holds only the frozen flags.
  descriptorRevision?: number;
  payloadLabel: string;
  functionLabel: string;
  type?: string;
  category?: string;
  activationPattern?: string;
  capabilityFlags: string;
  /** PAYLOAD_STATE as the Client shows it, with its freshness (beliefs.ts). */
  state?: ReturnType<typeof view | typeof frozen>;
}

// What a Client reads with its own definitions when it does not support the Payload Manager's definition manifest:
// these never change between releases (PM #versions).
const FROZEN_FLAGS = ['DISARM', 'DEACTIVATE', 'PROTECTIVE'].map((flag) => `PAYLOAD_CAPABILITY_FLAGS_${flag}`);
/** The part of a PAYLOAD_STATE view that comes from the frozen fields: activation_state and what makes it current. */
function frozen(v: ReturnType<typeof view>) {
  if (!('activationState' in v)) return v;
  const { activationState, freshness } = v;
  return { activationState, freshness, ...('keptInView' in v && { keptInView: v.keptInView }) };
}
const traits = (f: FunctionBelief) => traitsOf(f.capabilityFlags === '0' ? [] : f.capabilityFlags.split(' | '), f.activationPattern ?? 'UNKNOWN');

/** How long a request stays valid, from its stamp. */
const VALID_FOR_MS = 5000;
const FINAL = ['COMPLETED', 'FAILED', 'CANCELLED'];
// The fields of the status key, besides the requester and responder.
const STATUS_KEY = ['session_id', 'request_id', 'operation', 'payload_id', 'function_id', 'descriptor_revision', 'profile_version', 'action_id', 'property_id', 'binding_id'];

/** `landedState` gives the vehicle's MAV_LANDED_STATE entry name at a virtual time, or undefined while none is reported. */
export function client(decl: ClientDecl, landedState: (nowMs: number) => string | undefined = () => undefined): Party {
  /** Keyed by the manager's `system/component`. */
  const belief: Record<string, ManagerBelief> = {};
  const states: Record<string, StateBelief> = {}; // keyed by `manager/payload/function`
  const SESSION = 7; // shortcut: one fixed session per run, the same for every Client (their requester IDs tell their requests apart); restarts (ticket 08) need fresh ones
  let requestId = 0;
  /** Every operation request sent, by request_id, so that a resend is identical. */
  const sent = new Map<number, { to: string; fields: Fields }>();
  /** The definition manifest digests in this Client's release configuration. */
  const supported = decl.dialectSupport === 'none' ? [] : [MANIFEST_SHA256];
  /** What the Client knows of each manager's clock, keyed like `belief`. */
  const clocks: Record<string, { basis?: string; probes: number; sent?: { ts1: bigint; ms: number }; estimate?: Estimate }> = {};
  /** One TIMESYNC probe to a manager whose reports use the INSTANCE_MONOTONIC basis, repeated until a newer probe replaces it. */
  const probe = (io: Io, key: string) => {
    const c = clocks[key];
    const n = ++c.probes;
    const [system, component] = key.split('/').map(Number);
    c.sent = { ts1: utcUsec(io.now) * 1000n, ms: io.now };
    io.send('TIMESYNC', { tc1: 0n, ts1: c.sent.ts1, target_system: system, target_component: component }, RULES.timesyncProbe);
    io.after(PROBE_MS, () => { if (c.probes === n) probe(io, key); });
  };
  /**
   * The time now on a manager's clock of the given basis, for one payload instance: the Client's own
   * UTC, or its TIMESYNC estimate. Undefined when the Client has no usable time basis.
   */
  const timeOn = (key: string, basis: unknown, nowMs: number, payloadId: unknown, epoch: unknown): Reading | undefined =>
    basis === 'UNIX_UTC' ? { usec: utcUsec(nowMs), uncertaintyUsec: 0 }
      : basis === 'INSTANCE_MONOTONIC' ? estimated(clocks[key]?.estimate, nowMs, payloadId, epoch) : undefined;
  const forMe = (m: any) => m.target_system === decl.systemId && m.target_component === decl.componentId;
  const request = (io: Io, to: any, messageId: number, params: number[] = []) => {
    if (!supported.length) return; // it could interpret no answer, so it only listens to the announcements (RULES.stopOnly's reading)
    const [param2 = 0, param3 = 0, param4 = 0, param5 = 0] = params;
    io.send('COMMAND_LONG', {
      target_system: to.srcSystem, target_component: to.srcComponent, command: mavlink20.MAV_CMD_REQUEST_MESSAGE,
      param1: messageId, param2, param3, param4, param5,
    }, RULES.discover);
  };

  /** Managers whose COMPONENT_METADATA request is still unanswered. */
  const awaitingMetadata = new Set<string>();
  /** request_ids of the operator's own catalogue-status queries, which do not restart discovery. */
  const operatorQueries = new Set<number>();
  /** The operator's query or stream command, to the first manager discovered. */
  const command = (io: Io, c: ReportCommand) => {
    const key = Object.keys(belief)[0];
    if (!key) return;
    // Without a supported manifest it could interpret no answer, so it sends no query (RULES.stopOnly's reading).
    if (belief[key].manifest !== 'supported') return void (belief[key].withheld ??= []).push(`${c.name} for ${c.message}`);
    const [system, component] = key.split('/').map(Number);
    const id = mavlink20[`MAVLINK_MSG_ID_${c.message}`];
    const selectors = [c.payloadId ?? 0, c.functionId ?? 0, c.recordId ?? 0];
    // A catalogue-status query carries the Client's request and session instead of selectors.
    const params = c.name === 'MAV_CMD_SET_MESSAGE_INTERVAL' ? [c.intervalUs ?? 0, ...selectors]
      : c.message === 'PAYLOAD_CATALOGUE_STATUS' ? [0, 0, operatorQueries.add(++requestId) && requestId, SESSION] : selectors;
    io.send('COMMAND_LONG', {
      target_system: system, target_component: component, command: mavlink20[c.name], param1: id,
      ...Object.fromEntries(params.map((v, i) => [`param${i + 2}`, v])),
    }, RULES.operatorCommand);
  };

  return {
    id: decl.id, name: decl.name, role: 'Client', tx: endpoint(decl.systemId, decl.componentId),
    belief: (nowMs) => Object.fromEntries(Object.entries(belief).map(([key, b]) => [key, {
      ...b,
      time: clocks[key].basis === 'UNIX_UTC' ? 'trusted UTC' as const
        : Object.entries(b.functions).some(([fk, f]) => timeOn(key, clocks[key].basis, nowMs, fk.split('/')[0], f.instanceEpoch)) ? 'TIMESYNC estimate' as const : 'no usable basis' as const,
      functions: Object.fromEntries(Object.entries(b.functions).map(([fk, f]) => {
        const state = view(states[`${key}/${fk}`] ?? {}, (r) => timeOn(key, r.time_basis, nowMs, r.payload_id, r.instance_epoch));
        if (b.manifest !== 'supported') return [fk, { ...f, state: frozen(state) }];
        return [fk, { ...f, state: { ...state, ...shownWith(state, traits(f), landedState(nowMs)) } }];
      })),
    }])),
    start() {},
    act(action: ClientAction, io) {
      if ('command' in action) return command(io, action.command);
      if ('resend' in action) {
        const earlier = sent.get(action.resend);
        if (earlier) io.send('PAYLOAD_OPERATION_REQUEST', earlier.fields, RULES.repeat);
        return;
      }
      // shortcut: the operator addresses the first manager the Client discovered; ticket 12 brings several.
      const [key, b] = Object.entries(belief)[0] ?? [];
      if (!b) return;
      const fk = `${action.payloadId}/${action.functionId}`;
      const f = b.functions[fk];
      const operation = action.operation.replace('PAYLOAD_OPERATION_', '') as Operation;
      // Without a supported manifest: only a generic stop that the PAYLOAD_INFO of a function without PROTECTIVE advertises.
      if (b.manifest !== 'supported' && !(f && stopOf(operation, traits(f)) && traits(f).flags.has(operation))) {
        (b.withheld ??= []).push(`${operation} of function ${fk}`);
        return;
      }
      const [system, component] = key.split('/').map(Number);
      // Stamped at the estimate less its uncertainty, so that an error makes it look older, never newer, than it is.
      const basis = clocks[key].basis;
      const at = timeOn(key, basis, io.now, action.payloadId, f?.instanceEpoch);
      const fields: Fields = {
        request_time_usec: at ? at.usec - BigInt(at.uncertaintyUsec) : 0n, time_basis: at ? basis : 'UNKNOWN', valid_for_msec: VALID_FOR_MS,
        // A function not yet described still gets a request: a generic stop needs neither its instance nor its description.
        instance_epoch: BigInt(f?.instanceEpoch ?? 0), descriptor_revision: f?.descriptorRevision ?? 0,
        request_id: ++requestId, session_id: SESSION, payload_id: action.payloadId, function_id: action.functionId,
        target_system: system, target_component: component, requester_system_id: decl.systemId, requester_component_id: decl.componentId,
        operation,
        profile_version: 0, action_id: 0, property_id: 0, binding_id: 0, input_len: 0, // a generic operation
      };
      sent.set(requestId, { to: key, fields });
      b.requests[requestId] = { operation: fields.operation as string, function: fk, stage: 'SENT', result: 'UNKNOWN' };
      const stop = stopOf(operation, f && traits(f));
      io.send('PAYLOAD_OPERATION_REQUEST', fields, !at ? (stop ? RULES.stopWithoutBasis : RULES.requestWithoutBasis) : b.manifest === 'supported' ? RULES.request : RULES.stopOnly);
    },
    receive(m, io) {
      const from = m._header;
      const key = `${from.srcSystem}/${from.srcComponent}`;
      const known = belief[key];
      if (m._name === 'HEARTBEAT' && !known) {
        belief[key] = { manifest: 'unknown', time: 'no usable basis', functions: {}, requests: {} };
        clocks[key] = { probes: 0 };
        awaitingMetadata.add(key);
        request(io, from, mavlink20.MAVLINK_MSG_ID_COMPONENT_METADATA);
      }
      if (!known) return;
      const f = display(m);
      const c = clocks[key];
      if (f.time_basis) c.basis = String(f.time_basis).replace('PAYLOAD_TIME_BASIS_', '');
      if (m._name === 'TIMESYNC') {
        // An estimate is taken only from the reporting component's own answer, addressed to this Client, to its latest probe.
        const { tc1, ts1 } = values(m) as { tc1: bigint; ts1: bigint };
        if (!forMe(m) || !tc1 || ts1 !== c.sent?.ts1) return;
        const epochs = Object.fromEntries(Object.entries(known.functions).map(([fk, fn]) => [fk.split('/')[0], fn.instanceEpoch]));
        c.estimate = estimate(c.sent.ms, io.now, tc1, epochs);
        c.sent = undefined;
      } else if (m._name === 'COMMAND_ACK' && forMe(m) && m.command === mavlink20.MAV_CMD_REQUEST_MESSAGE && awaitingMetadata.delete(key)) {
        // shortcut: the first REQUEST_MESSAGE ack is taken as the COMPONENT_METADATA one; only UNSUPPORTED is simulated (ticket 14 brings catalogues).
        // No general metadata: catalogue support is unknown, but the status still names the release.
        request(io, from, mavlink20.MAVLINK_MSG_ID_PAYLOAD_CATALOGUE_STATUS, [0, 0, ++requestId, SESSION]);
      } else if (m._name === 'PAYLOAD_CATALOGUE_STATUS' && (forMe(m) || m.target_system === 0)) {
        known.manifest = supported.includes(f.definition_manifest_sha256 as string) ? 'supported' : 'unsupported';
        if (known.manifest === 'supported') known.catalogue = f.catalogue_state as string;
        const answersMe = m.requester_system_id === decl.systemId && m.requester_component_id === decl.componentId
          && m.session_id === SESSION && m.request_id === requestId && !operatorQueries.has(requestId);
        if (answersMe && known.manifest === 'supported') request(io, from, mavlink20.MAVLINK_MSG_ID_PAYLOAD_INFO);
      } else if (known.manifest !== 'supported' && !['PAYLOAD_INFO', 'PAYLOAD_STATE', 'PAYLOAD_OPERATION_STATUS'].includes(m._name)) {
        // Without a supported manifest digest no other payload message is interpreted.
      } else if (m._name === 'PAYLOAD_INFO') {
        const fk = `${m.payload_id}/${m.function_id}`;
        const limited = known.manifest !== 'supported';
        const isNew = !limited && known.functions[fk]?.descriptorRevision === undefined; // not yet read in full
        // The payload's instance epoch is adopted here; a clock estimate ages only reports of the epoch adopted when it was made.
        const adopts = !Object.entries(known.functions).some(([k, g]) => k.startsWith(`${m.payload_id}/`) && g.instanceEpoch === f.instance_epoch);
        if (adopts && c.basis === 'INSTANCE_MONOTONIC' && decl.timesync !== false) probe(io, key);
        // Without a supported manifest it is read for its frozen fields only: identity, labels, and the stop flags.
        known.functions[fk] = limited ? {
          instanceEpoch: f.instance_epoch as string, payloadLabel: f.payload_label as string, functionLabel: f.function_label as string,
          capabilityFlags: (f.capability_flags as string).split(' | ').filter((flag) => FROZEN_FLAGS.includes(flag)).join(' | ') || '0',
        } : {
          instanceEpoch: f.instance_epoch as string, descriptorRevision: m.descriptor_revision,
          payloadLabel: f.payload_label as string, functionLabel: f.function_label as string,
          type: f.function_type as string, category: f.payload_category as string, activationPattern: f.activation_pattern as string,
          capabilityFlags: f.capability_flags as string,
        };
        if (isNew) request(io, from, mavlink20.MAVLINK_MSG_ID_PAYLOAD_STATE, [m.payload_id, m.function_id]);
      } else if (m._name === 'PAYLOAD_STATE') {
        const fk = `${m.payload_id}/${m.function_id}`;
        const fn = known.functions[fk];
        if (!fn) return; // shortcut: a report for a function not yet described is dropped; ticket 08 brings epoch adoption
        observe((states[`${key}/${fk}`] ??= {}), named(m) as Report, traits(fn));
      } else if (m._name === 'PAYLOAD_OPERATION_STATUS') {
        const s = named(m);
        const mine = sent.get(m.request_id);
        // Accepted only when the full status key matches the request; a final stage is never replaced.
        if (!mine || mine.to !== key || s.requester_system_id !== decl.systemId || s.requester_component_id !== decl.componentId) return;
        if (s.responder_system_id !== from.srcSystem || s.responder_component_id !== from.srcComponent) return;
        if (STATUS_KEY.some((k) => s[k] !== mine.fields[k]) || s.requested_instance_epoch !== mine.fields.instance_epoch) return;
        const r = known.requests[m.request_id];
        if (FINAL.includes(r.stage)) return;
        Object.assign(r, { stage: s.stage, result: s.result });
        if (s.result === 'PREEMPTED' && known.manifest === 'supported') {
          r.preempting = s.preempting_system_id ? `${s.preempting_system_id}/${s.preempting_component_id} by ${s.preempting_change_source}` : `${s.preempting_change_source}`;
        }
      }
    },
  };
}
