// The Client's fixed protocol behaviour: discovery, the operator's requests, and its belief
// about each function (beliefs.ts holds the PAYLOAD_STATE belief model).
import { type Report, type StateBelief, freshness, observe, observeResource, resourceView, view } from './beliefs.ts';
import { type Estimate, PROBE_MS, type Reading, estimate, estimated, utcUsec } from './clock.ts';
import { CATALOGUE_RULES, CATALOGUE_TYPE, crc32 } from './catalogue.ts';
import { type Control, readStatus } from './control.ts';
import { type Fields, componentKey, display, endpoint, named, values } from './codec.ts';
import type { Io, Party } from './engine.ts';
import { EVENTS_TYPE, EVENT_RULES, defined, definesEvent, unpackArgs } from './events.ts';
import { ftpDownload } from './ftp.ts';
import { INHIBIT_RULES, type Inventory, REPLY_WAIT_MS, inhibitionsView, measurementsView } from './inhibitions.ts';
import { type Operation, canReportArmed, stopOf, traitsOf } from './lifecycle.ts';
import { mavlink20 } from './mavlink.ts';
import type { ClientAction, ClientDecl, ReportCommand } from './project.ts';
import { IO_BYTES, binding, canonical, declaring, profileKey, sha256, utf8 } from './profiles.ts';
import { MANIFEST_SHA256 } from './release.ts';
import { shownWith } from './protective.ts';
import { type Rule, RULES } from './rules.ts';

export interface ManagerBelief {
  manifest: 'supported' | 'unsupported' | 'unknown';
  catalogue?: string;
  /** The catalogue's URI, from the general metadata file. */
  catalogueUri?: string;
  /** The last catalogue downloaded and validated. */
  catalogueFile?: { revision: number; crc: number; bytes: number };
  /** The catalogue inventory lease (PM #catalogue-status-and-the-inventory-lease). */
  lease: 'none' | 'held' | 'stale' | 'expired';
  /** The Client's time basis for this manager's reports and for its requests to it. */
  time: 'trusted UTC' | 'TIMESYNC estimate' | 'no usable basis';
  /** Keyed by `payload_id/function_id`. */
  functions: Record<string, FunctionBelief>;
  /** The Client's own operation requests to this manager, keyed by request_id, with the latest status it accepted. */
  requests: Record<string, {
    operation: string; function: string; stage: string; result: string; preempting?: string;
    /** A PROFILE request's result or read value, as canonical JSON. */
    output?: string;
    /** Its latest cancel: SENT, the refusal or stage that answered it, or UNKNOWN once its wait ran out. */
    cancel?: string;
  }>;
  /** Capability profiles the catalogue references, by profileId/profileVersion: downloading, verified against their SHA-256, or failed. */
  profiles?: Record<string, 'downloading' | 'verified' | 'failed'>;
  managerEpoch?: string;
  /** A new instance_epoch seen for a payload, by payload_id, not yet adopted: an instance change is being confirmed. */
  pendingEpochs?: Record<string, string>;
  /** Set while nothing comes back from the manager, with the stop the operator may choose for each function last reported not safe. */
  noReturnPath?: { silentForMs: number; offers: { function: string; operation: 'DISARM' | 'DEACTIVATE'; instanceEpoch: string; descriptorRevision: number }[] };
  /** The operator's actions the Client did not send, because without a supported manifest it may send only a generic stop. */
  withheld?: string[];
  /** Profile events, when the manager's general metadata lists events metadata (GP #events). */
  events?: EventsBelief;
  /**
   * Who controls the manager, from the latest CONTROL_STATUS: its own while a GCS holds control of it, else its system manager's.
   * `request`: the result of the operator's latest MAV_CMD_REQUEST_OPERATOR_CONTROL to it.
   */
  control?: { gcsMain: number; from: 'Payload Manager' | 'system manager'; takeoverAllowed: boolean; request?: string; takeoverAskedBy?: number };
}
export interface EventsBelief {
  /** The events metadata file, read over MAVLink FTP once the catalogue's profiles are. */
  metadata: 'not read' | 'downloading' | 'read' | 'failed';
  /** Each events-bound profile event, by `payload/function eventId`: usable once the metadata defines it under its eventScope ID. */
  bindings: Record<string, 'usable' | 'unusable'>;
  /** The events shown, in sequence order, with their data. */
  shown: { sequence: number; function: string; event: string; name: string; data: Record<string, number | string> }[];
  /** Sequences asked for again with REQUEST_EVENT and not yet received. */
  requested: number[];
  /** Sequences RESPONSE_EVENT_ERROR answered: lost. */
  lost: number[];
  /** Sequences whose instance_epoch is not the instance in use: set aside. */
  setAside: number[];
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
  /** PAYLOAD_RESOURCE as the Client shows it, for a function that advertises RESOURCE. */
  resource?: ReturnType<typeof resourceView>;
  /** Each PAYLOAD_INHIBIT the catalogue lists or that arrived, for a function that advertises INHIBIT. */
  inhibitions?: ReturnType<typeof inhibitionsView>;
  /** Each PAYLOAD_MEASUREMENT the catalogue lists or that arrived, for a function that advertises MEASUREMENT. */
  measurements?: ReturnType<typeof measurementsView>;
}

/** The Client's verification period for the catalogue lease, also each poll's response timeout. The simulator's choice. */
export const LEASE_PERIOD_MS = 10000;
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
export const VALID_FOR_MS = 5000;
const FINAL = ['COMPLETED', 'FAILED', 'CANCELLED'];
// The docs leave these to the application (GP #lost-replies-and-one-way-links).
/** Silence after which a Client resends a request that has no final status, identical and under the same key. */
export const RETRY_MS = 2500;
/** When a request with no final status ends, with its outcome unknown. */
export const TIMEOUT_MS = 2 * VALID_FOR_MS;
/** The round-trip allowance, and the bounded time that caps the probe backoff (GP #instance-changes gives 60 s as an example). */
export const ROUND_TRIP_MS = 1000;
export const BOUNDED_MS = 60000;
/** Silence after which the Client tells its operator that nothing comes back. The simulator's reading: three missed HEARTBEATs; GP sets no threshold. */
export const SILENCE_MS = 3000;
const NOT_SAFE = ['ARMING', 'ARMED', 'ACTIVATING', 'ACTIVE', 'DEACTIVATING'];
/** The stage and result pairs PAYLOAD_OPERATION_STAGE allows; a cancel's answer may also carry a refusal with a non-final stage. */
const PAIRS: Record<string, string[]> = {
  RECEIVED: ['UNKNOWN'], ACCEPTED: ['UNKNOWN'], EXECUTING: ['UNKNOWN'], CANCELLING: ['UNKNOWN'],
  COMPLETED: ['SUCCESS', 'OUTPUT_TOO_LARGE', 'FAILED'],
  FAILED: ['UNKNOWN', 'FAULT', 'FAILED', 'UNAVAILABLE', 'INHIBITED', 'STALE_INSTANCE'],
  REJECTED: ['UNSUPPORTED', 'INVALID_TARGET', 'STALE_INSTANCE', 'EXPIRED', 'INHIBITED', 'UNAVAILABLE', 'FAULT', 'DENIED', 'INVALID_INPUT', 'UNKNOWN_ACTION', 'PROFILE_MISMATCH', 'WRONG_STATE', 'NOT_IN_CONTROL', 'TEMPORARILY_REJECTED'],
  CANCELLED: ['CANCELLED', 'PREEMPTED'], UNKNOWN: ['UNKNOWN', 'DUPLICATE'],
};
const CANCEL_REFUSALS = ['DENIED', 'EXPIRED', 'UNSUPPORTED', 'CANCEL_REFUSED'];
/** Whether a status carries a pair PAYLOAD_OPERATION_STAGE allows; any other is discarded and leaves the outcome unknown. */
export const validPair = (stage: string, result: string, answersCancel: boolean) =>
  !!PAIRS[stage]?.includes(result) || (answersCancel && ['RECEIVED', 'ACCEPTED', 'EXECUTING', 'CANCELLING'].includes(stage) && CANCEL_REFUSALS.includes(result));
// The fields of the status key, besides the requester and responder.
const STATUS_KEY = ['session_id', 'request_id', 'operation', 'payload_id', 'function_id', 'descriptor_revision', 'profile_version', 'action_id', 'property_id', 'binding_id'];

export function client(decl: ClientDecl): Party {
  /** Keyed by the manager's `system/component`. */
  const belief: Record<string, ManagerBelief> = {};
  const states: Record<string, StateBelief> = {}; // keyed by `manager/payload/function`
  const resources: Record<string, Fields> = {}; // the newest PAYLOAD_RESOURCE, keyed alike
  /** The newest PAYLOAD_INHIBIT and PAYLOAD_MEASUREMENT of each record, and when one last arrived, keyed by `manager/payload/function/message/id`. */
  const records: Record<string, Fields> = {};
  const arrived: Record<string, number> = {};
  /** Each function's inventory, by `payload/function`, from the last catalogue validated from each manager. */
  const inventories: Record<string, Record<string, Inventory>> = {};
  const recordsOf = (prefix: string) => Object.fromEntries(Object.entries(records).filter(([k]) => k.startsWith(prefix)).map(([k, r]) => [k.slice(prefix.length), r]));
  const SESSION = 7; // shortcut: one fixed session per run, the same for every Client (their requester IDs tell their requests apart); give each Client run a fresh one when a Scenario restarts a Client
  let requestId = 0;
  /** Every operation request sent, by request_id, so that a resend is identical. */
  const sent = new Map<number, { to: string; fields: Fields; heard: number; first: number; probe?: boolean; cancelMsec?: number; cancelTime?: bigint }>();
  /** Verified profile documents, by `manager/profileId/profileVersion`. */
  const profileDocs = new Map<string, any>();
  /** Instance epochs by `manager/payload`: adopted, pending, and those whose order is forgotten after a restart. */
  const adopted = new Map<string, bigint>();
  const pending = new Map<string, bigint>();
  const forgotten = new Set<string>();
  /** The outstanding probe for each `manager/payload`, by request_id. */
  const probes = new Map<string, number>();
  /** Reports of a pending epoch, held aside by `manager/payload/function` until it is adopted. */
  const held = new Map<string, Report>();
  /** Each vehicle's landed state, by system ID, from the latest EXTENDED_SYS_STATE of that system (MAV_LANDED_STATE entry name). */
  const landed = new Map<number, string>();
  /** When each manager was last heard from, by `system/component`. */
  const heard = new Map<string, number>();
  /** Managers whose restart the Client has seen since each request was sent: no status will come. */
  const restartedSince = new Set<number>();
  /** Whether a request still waits for its outcome: no final stage, no rejection, and not timed out. */
  const waiting = (id: number) => {
    const r = sent.get(id) && belief[sent.get(id)!.to]?.requests[id];
    return !!r && ![...FINAL, 'REJECTED', 'UNKNOWN', 'TIMED_OUT'].includes(r.stage);
  };
  /** Resends a request that has had no status for RETRY_MS, until its timeout. */
  const watch = (io: Io, id: number, ms = RETRY_MS) =>
    io.after(ms, () => {
      const s = sent.get(id)!;
      if (!waiting(id) || restartedSince.has(id)) return; // a restarted manager holds no record: no status comes
      const silent = io.now - s.heard;
      if (silent < RETRY_MS) return watch(io, id, RETRY_MS - silent); // heard from since
      if (io.now - (heard.get(s.to) ?? 0) >= SILENCE_MS) return watch(io, id); // nothing comes back: a resend would get no answer either
      io.send('PAYLOAD_OPERATION_REQUEST', s.fields, RULES.resend);
      s.heard = io.now;
      watch(io, id);
    });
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

  /**
   * Whether a report or announcement of `m.instance_epoch` is used, held aside while its epoch is pending, or discarded
   * (GP #instance-changes). `current`: the report can be shown current.
   */
  const epoch = (io: Io, key: string, from: any, m: any, current: boolean): 'use' | 'hold' | 'discard' => {
    const k = `${key}/${m.payload_id}`;
    const e = named(m).instance_epoch as bigint; // raw uint64 fields are not bigints
    const a = adopted.get(k);
    // shortcut: the first epoch seen is used at once, since discovery's PAYLOAD_STATE query follows; the docs ask for evidence even then.
    if (a === undefined) return adopted.set(k, e), clockProbe(io, key), 'use';
    if (e === a) return 'use';
    if (e === 0n || (e < a && !forgotten.has(k))) return 'discard'; // the later instance is the one adopted most recently
    // shortcut: observation times never order two epochs; compare them when a Scenario has two epochs observed out of order.
    if (current) return adopt(io, key, from, m.payload_id, e), 'use';
    pending.set(k, e);
    probeEpoch(io, key, from, m.payload_id);
    return 'hold';
  };

  /** Adopts a new instance: ends the old view, then rediscovers the payload, building the new view from what arrived meanwhile. */
  const adopt = (io: Io, key: string, from: any, payloadId: number, e: bigint) => {
    const k = `${key}/${payloadId}`;
    adopted.set(k, e);
    pending.delete(k);
    forgotten.delete(k);
    clockProbe(io, key); // the estimate ages only reports of the epoch adopted when it was made
    const b = belief[key];
    for (const fk of Object.keys(b.functions)) {
      if (!fk.startsWith(`${payloadId}/`)) continue;
      const f = b.functions[fk];
      const report = held.get(`${key}/${fk}`);
      held.delete(`${key}/${fk}`);
      delete resources[`${key}/${fk}`]; // the new instance's units are rediscovered with it
      for (const k of Object.keys(records)) if (k.startsWith(`${key}/${fk}/`)) delete records[k];
      // A report kept in view outlasts the change; the newest held report of the new instance starts the new view.
      if (report?.instance_epoch === e) observe((states[`${key}/${fk}`] ??= {}), report, traits(f));
      delete b.functions[fk];
    }
    request(io, from, mavlink20.MAVLINK_MSG_ID_PAYLOAD_INFO, [payloadId]);
  };

  /** Probes a pending epoch with operation NONE: one outstanding per payload, each retry under a new request_id, backing off. */
  const probeEpoch = (io: Io, key: string, from: any, payloadId: number, wait = ROUND_TRIP_MS) => {
    const k = `${key}/${payloadId}`;
    const fk = Object.keys(belief[key].functions).find((f) => f.startsWith(`${payloadId}/`));
    // Without a supported manifest it sends only generic stops, so no NONE probe: a current report adopts the epoch instead.
    if (probes.has(k) || !fk || !supported.length) return;
    const f = belief[key].functions[fk];
    const id = ++requestId;
    const fields = operationFields(io, key, f, id, payloadId, Number(fk.split('/')[1]), 'NONE');
    sent.set(id, { to: key, fields, heard: io.now, first: io.now, probe: true });
    probes.set(k, id);
    io.send('PAYLOAD_OPERATION_REQUEST', fields, RULES.probe);
    io.after(ROUND_TRIP_MS + wait, () => {
      if (probes.get(k) !== id || !pending.has(k)) return;
      probes.delete(k);
      probeEpoch(io, key, from, payloadId, Math.min(2 * wait, BOUNDED_MS));
    });
  };

  const operationFields = (io: Io, key: string, f: FunctionBelief | undefined, id: number, payloadId: number, functionId: number, operation: string): Fields => {
    const [system, component] = key.split('/').map(Number);
    // Stamped at the estimate less its uncertainty, so that an error makes it look older, never newer, than it is.
    const basis = clocks[key].basis;
    const at = timeOn(key, basis, io.now, payloadId, f?.instanceEpoch);
    return {
      request_time_usec: at ? at.usec - BigInt(at.uncertaintyUsec) : 0n, time_basis: at ? basis : 'UNKNOWN', valid_for_msec: VALID_FOR_MS,
      // A function not yet described still gets a request: a generic stop needs neither its instance nor its description.
      instance_epoch: BigInt(f?.instanceEpoch ?? 0), descriptor_revision: f?.descriptorRevision ?? 0,
      request_id: id, session_id: SESSION, payload_id: payloadId, function_id: functionId,
      target_system: system, target_component: component, requester_system_id: decl.systemId, requester_component_id: decl.componentId,
      operation, profile_version: 0, action_id: 0, property_id: 0, binding_id: 0, input_len: 0, // a generic operation
    };
  };

  const clockProbe = (io: Io, key: string) => {
    if (clocks[key].basis === 'INSTANCE_MONOTONIC' && decl.timesync !== false) probe(io, key);
  };

  const pendingOf = (key: string): Pick<ManagerBelief, 'pendingEpochs'> => {
    const of = [...pending].filter(([k]) => k.startsWith(`${key}/`)).map(([k, e]) => [k.slice(key.length + 1), String(e)]);
    return of.length ? { pendingEpochs: Object.fromEntries(of) } : {};
  };

  /** While nothing comes back, the operator is told and offered each stop; the Client never sends one by itself (GP #lost-replies-and-one-way-links). */
  const noReturnPath = (key: string, b: ManagerBelief, nowMs: number): Pick<ManagerBelief, 'noReturnPath'> => {
    const silentForMs = nowMs - (heard.get(key) ?? nowMs);
    if (silentForMs < SILENCE_MS) return {};
    const offers = Object.entries(b.functions).flatMap(([fk, f]) => {
      const last = states[`${key}/${fk}`]?.latest;
      const t = traits(f);
      // A disarm for a function that can be armed, else a deactivate; never either for a protective function, where it is no stop.
      const stop = stopOf(canReportArmed(t) ? 'DISARM' : 'DEACTIVATE', t);
      if (!last || !NOT_SAFE.includes(last.activation_state) || !stop) return [];
      if (b.manifest !== 'supported' && !t.flags.has(stop)) return []; // it may send only a stop that PAYLOAD_INFO advertises
      return [{ function: fk, operation: stop, instanceEpoch: String(last.instance_epoch), descriptorRevision: f.descriptorRevision ?? 0 }];
    });
    return { noReturnPath: { silentForMs, offers } };
  };

  /** Managers whose COMPONENT_METADATA request is still unanswered. */
  const awaitingMetadata = new Set<string>();
  /** request_ids of the operator's own catalogue-status queries, which do not restart discovery. */
  const operatorQueries = new Set<number>();
  /** The stream rules the Client installed, by `manager/message/selectors`, to reinstall after a restart. */
  const installed = new Map<string, Fields>();
  /**
   * The Client's outstanding queries for reports, by manager, and those it sends next, one at a time, since a
   * COMMAND_ACK does not repeat the selectors. shortcut: the next REQUEST_MESSAGE ack from that manager is taken as its answer.
   */
  const queries: Record<string, { now?: { message: string; selectors: number[]; sentMs: number }; next: { message: string; selectors: number[]; rule: Rule }[] }> = {};
  const query = (io: Io, key: string, message: string, selectors: number[], rule: Rule) => {
    const q = (queries[key] ??= { next: [] });
    if (q.now) return void q.next.push({ message, selectors, rule });
    const [system, component] = key.split('/').map(Number);
    q.now = { message, selectors, sentMs: io.now };
    io.send('COMMAND_LONG', {
      target_system: system, target_component: component, command: mavlink20.MAV_CMD_REQUEST_MESSAGE,
      param1: mavlink20[`MAVLINK_MSG_ID_${message}`], param2: selectors[0], param3: selectors[1], param4: selectors[2] ?? 0,
    }, rule);
  };
  /** A query's COMMAND_ACK: a wildcard too large is narrowed to each function, and an accepted one checked against the inventory. */
  const answered = (io: Io, key: string, result: number) => {
    const q = queries[key];
    const asked = q.now!;
    q.now = undefined;
    const [p, f, r] = asked.selectors;
    const flag = ({ PAYLOAD_INHIBIT: 'INHIBIT', PAYLOAD_MEASUREMENT: 'MEASUREMENT', PAYLOAD_RESOURCE: 'RESOURCE' } as Record<string, string>)[asked.message];
    if (result === mavlink20.MAV_RESULT_TEMPORARILY_REJECTED && !f) {
      for (const [fk, fn] of Object.entries(belief[key].functions)) {
        const [pid, fid] = fk.split('/').map(Number);
        if ((!p || p === pid) && (!flag || fn.capabilityFlags.includes(`PAYLOAD_CAPABILITY_FLAGS_${flag}`))) q.next.push({ message: asked.message, selectors: [pid, fid, 0], rule: INHIBIT_RULES.narrowed });
      }
    }
    const sendNext = () => {
      const next = q.next.shift();
      if (next) query(io, key, next.message, next.selectors, next.rule);
    };
    if (result !== mavlink20.MAV_RESULT_ACCEPTED) return sendNext();
    // The next query waits for this one's replies, so that their reply windows do not add up.
    io.after(REPLY_WAIT_MS, () => {
      const missing: typeof q.next = [];
      if ((flag === 'INHIBIT' || flag === 'MEASUREMENT') && !r) {
        for (const [fk, inv] of Object.entries(inventories[key] ?? {})) {
          const [pid, fid] = fk.split('/').map(Number);
          if ((p && p !== pid) || (f && f !== fid)) continue;
          const ids = flag === 'INHIBIT' ? inv.inhibitions.map((i) => i.inhibitId) : inv.measurements.map((m) => m.measurementId);
          for (const id of ids) if (!(arrived[`${key}/${fk}/${asked.message}/${id}`] >= asked.sentMs)) missing.push({ message: asked.message, selectors: [pid, fid, id], rule: INHIBIT_RULES.missing });
        }
      }
      q.next.unshift(...missing);
      if (!q.now) sendNext();
    });
  };

  /** The operator's query or stream command, to the manager at `key`. */
  const command = (io: Io, c: ReportCommand, key: string) => {
    if (!belief[key]) return;
    // Without a supported manifest it could interpret no answer, so it sends no query (RULES.stopOnly's reading).
    if (belief[key].manifest !== 'supported') return void (belief[key].withheld ??= []).push(`${c.name} for ${c.message}`);
    const [system, component] = key.split('/').map(Number);
    const id = mavlink20[`MAVLINK_MSG_ID_${c.message}`];
    const selectors = [c.payloadId ?? 0, c.functionId ?? 0, c.recordId ?? 0];
    if (c.name === 'MAV_CMD_REQUEST_MESSAGE' && c.message !== 'PAYLOAD_CATALOGUE_STATUS') return query(io, key, c.message, selectors, RULES.operatorCommand);
    // A catalogue-status query carries the Client's request and session instead of selectors.
    const params = c.name === 'MAV_CMD_SET_MESSAGE_INTERVAL' ? [c.intervalUs ?? 0, ...selectors]
      : c.message === 'PAYLOAD_CATALOGUE_STATUS' ? [0, 0, operatorQueries.add(++requestId) && requestId, SESSION] : selectors;
    const fields = {
      target_system: system, target_component: component, command: mavlink20[c.name], param1: id,
      ...Object.fromEntries(params.map((v, i) => [`param${i + 2}`, v])),
    };
    if (c.name === 'MAV_CMD_SET_MESSAGE_INTERVAL') {
      const rule = `${key}/${c.message}/${selectors.join('/')}`;
      if ((c.intervalUs ?? 0) > 0) installed.set(rule, fields);
      else installed.delete(rule); // removed, or back to the default, which needs no reinstalling
    }
    io.send('COMMAND_LONG', fields, RULES.operatorCommand);
  };

  /** Managers whose COMPONENT_METADATA is awaited after an ACCEPTED ack. */
  const awaitingGeneral = new Set<string>();
  /** Per manager: the latest AVAILABLE status, the file being downloaded, the lease's start, and outstanding lease polls by request_id. */
  const catalogues: Record<string, { status?: Fields; downloading?: string; leaseFromMs?: number; polls: Map<number, number>; ftp?: (m: any) => boolean; doc?: any }> = {};
  const fileKey = (s: Fields) => `${s.manager_epoch}/${s.catalogue_revision}/${s.catalogue_file_crc}/${s.payload_count}/${s.function_count}`;
  const me = { system: decl.systemId, component: decl.componentId };
  const poll = (io: Io, to: any) => {
    const key = componentKey(to.srcSystem, to.srcComponent);
    catalogues[key].polls.set(++requestId, io.now);
    io.send('COMMAND_LONG', {
      target_system: to.srcSystem, target_component: to.srcComponent, command: mavlink20.MAV_CMD_REQUEST_MESSAGE,
      param1: mavlink20.MAVLINK_MSG_ID_PAYLOAD_CATALOGUE_STATUS, param4: requestId, param5: SESSION,
    }, CATALOGUE_RULES.lease);
  };
  /** Downloads the file the latest AVAILABLE status names, validates it against that status, then polls to confirm it. */
  const download = (io: Io, to: any, b: ManagerBelief) => {
    const key = componentKey(to.srcSystem, to.srcComponent);
    const c = catalogues[key];
    const s = c.status!;
    c.downloading = fileKey(s);
    c.ftp = ftpDownload(io, me, { system: to.srcSystem, component: to.srcComponent }, b.catalogueUri!.slice('mftp://'.length), (bytes) => {
      c.ftp = undefined;
      if (!bytes) {
        // Three failed attempts in a row: the next series starts after one verification period, unless a status names another file first.
        c.downloading = undefined;
        const failed = fileKey(s);
        return void io.after(LEASE_PERIOD_MS, () => {
          if (!c.downloading && !c.ftp && c.status && fileKey(c.status) === failed && b.catalogueFile?.crc !== s.catalogue_file_crc) download(io, to, b);
        });
      }
      // PM #validating-documents, checks 1, 3, 5 (without the per-entry match) and 6. shortcut: no schema check at the Client; the engine validates every published catalogue.
      let doc: any;
      try { doc = JSON.parse(new TextDecoder().decode(bytes)); } catch { doc = undefined; }
      const valid = doc && crc32(bytes) === s.catalogue_file_crc && doc.managerEpoch === String(s.manager_epoch) && doc.catalogueRevision === s.catalogue_revision
        && doc.definitionManifest?.sha256 === MANIFEST_SHA256 && doc.payloads.length === s.payload_count
        && doc.payloads.reduce((n: number, p: any) => n + p.functions.length, 0) === s.function_count;
      if (valid && c.status && fileKey(c.status) === c.downloading) {
        b.catalogueFile = { revision: s.catalogue_revision as number, crc: s.catalogue_file_crc as number, bytes: bytes.length };
        c.doc = doc;
        inventories[key] = Object.fromEntries(doc.payloads.flatMap((p: any) => p.functions.map((f: any) => [`${p.payloadId}/${f.functionId}`, {
          inhibitions: (f.inhibitions ?? []).map(({ inhibitId, label }: any) => ({ inhibitId, label })),
          measurements: (f.measurements ?? []).map(({ measurementId, label }: any) => ({ measurementId, label })),
        }])));
      }
      c.downloading = undefined;
      fetchProfiles(io, to, b);
      poll(io, to); // confirms the file, or names the current one to fetch instead
    });
  };

  /** Per manager: the events metadata's URI and document, the usable bindings by `payload/function#id`, and the last sequence seen. */
  const eventState: Record<string, { uri: string; doc?: any; usable: Map<string, { eventId: string; name: string }>; last?: number }> = {};
  /** Reads the events metadata once, then checks each events-bound profile event against it (PM #validating-documents). */
  const fetchEvents = (io: Io, to: any, b: ManagerBelief) => {
    const key = componentKey(to.srcSystem, to.srcComponent);
    const es = eventState[key];
    const c = catalogues[key];
    if (!es || !b.events || c.ftp) return;
    // shortcut: read once; a definition missing from it is not read again for a later catalogue revision.
    if (b.events.metadata === 'not read') {
      b.events.metadata = 'downloading';
      c.ftp = ftpDownload(io, me, { system: to.srcSystem, component: to.srcComponent }, es.uri.slice('mftp://'.length), (bytes) => {
        c.ftp = undefined;
        try { es.doc = bytes && JSON.parse(new TextDecoder().decode(bytes)); } catch { es.doc = undefined; }
        b.events!.metadata = es.doc ? 'read' : 'failed';
        fetchEvents(io, to, b);
      });
      return;
    }
    es.usable.clear();
    b.events.bindings = {};
    for (const p of c.doc?.payloads ?? []) for (const f of p.functions) for (const ref of f.capabilityProfiles ?? []) {
      const doc = profileDocs.get(`${key}/${profileKey(ref)}`);
      for (const [eventId, { id }] of Object.entries<any>(ref.eventScope ?? {})) {
        const ev = doc?.events?.find((e: any) => e.eventId === eventId && e.binding?.service === 'events');
        const ok = !!ev && f.serviceBindings?.some((s: any) => s.service === 'events') && definesEvent(defined(es.doc, id), ev);
        b.events.bindings[`${p.payloadId}/${f.functionId} ${eventId}`] = ok ? 'usable' : 'unusable';
        if (ok) es.usable.set(`${p.payloadId}/${f.functionId}#${id}`, { eventId, name: ev.name });
      }
    }
  };
  /** Asks again for the events from `first` to `last`. */
  const requestEvents = (io: Io, key: string, first: number, last: number) => {
    const [system, component] = key.split('/').map(Number);
    const ev = belief[key].events!;
    for (let s = first; ; s = (s + 1) & 0xffff) {
      if (!ev.requested.includes(s)) ev.requested.push(s);
      if (s === last) break;
    }
    io.send('REQUEST_EVENT', { target_system: system, target_component: component, first_sequence: first, last_sequence: last }, EVENT_RULES.request);
  };
  /** A newer sequence than `last`, allowing for the 16-bit wrap. */
  const newer = (seq: number, last: number) => ((seq - last) & 0xffff) !== 0 && ((seq - last) & 0xffff) < 0x8000;
  /** EVENT: gaps before it are asked for, and a usable bound event of the instance in use is shown. */
  const event = (io: Io, key: string, m: any) => {
    const es = eventState[key];
    const ev = belief[key].events!;
    const seq = m.sequence as number;
    const asked = ev.requested.indexOf(seq);
    if (asked >= 0) ev.requested.splice(asked, 1);
    else if (es.last === undefined || newer(seq, es.last)) {
      if (es.last !== undefined && ((seq - es.last) & 0xffff) > 1) requestEvents(io, key, (es.last + 1) & 0xffff, (seq - 1) & 0xffff);
      es.last = seq;
    } else return; // seen already
    const def = defined(es.doc, m.id);
    if (!def) return;
    const { payload_id, function_id, instance_epoch, ...data } = unpackArgs(def.arguments, Array.from(m.arguments as string, (c) => c.charCodeAt(0)));
    const fk = `${payload_id}/${function_id}`;
    const bound = es.usable.get(`${fk}#${m.id}`);
    if (!bound) return; // unusable: nothing else is affected
    if (adopted.get(`${key}/${payload_id}`) !== instance_epoch) return void ev.setAside.push(seq);
    // Ordered by sequence, never by event_time_boot_ms.
    ev.shown.push({ sequence: seq, function: fk, event: bound.eventId, name: bound.name, data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, typeof v === 'bigint' ? String(v) : v])) });
    ev.shown.sort((a, b) => ((a.sequence - b.sequence + 0x8000) & 0xffff) - 0x8000);
  };

  /** Downloads, one at a time over MAVLink FTP, each profile the validated catalogue references, and verifies its digest (PM #capability-profiles). */
  const fetchProfiles = (io: Io, to: any, b: ManagerBelief) => {
    const key = componentKey(to.srcSystem, to.srcComponent);
    const c = catalogues[key];
    const got = (b.profiles ??= {});
    const ref = (c.doc?.payloads ?? []).flatMap((p: any) => p.functions.flatMap((f: any) => f.capabilityProfiles ?? []))
      .find((r: any) => !(profileKey(r) in got) && r.definitionUri.startsWith('mftp://'));
    if (c.ftp) return;
    if (!ref) return fetchEvents(io, to, b); // the events metadata is checked against the verified profiles
    got[profileKey(ref)] = 'downloading';
    c.ftp = ftpDownload(io, me, { system: to.srcSystem, component: to.srcComponent }, ref.definitionUri.slice('mftp://'.length), (bytes) => {
      c.ftp = undefined;
      let doc: any;
      try { doc = bytes && JSON.parse(new TextDecoder().decode(bytes)); } catch { doc = undefined; }
      const ok = !!bytes && sha256(bytes) === ref.sha256 && doc?.profileId === ref.profileId && doc?.profileVersion === ref.profileVersion;
      got[profileKey(ref)] = ok ? 'verified' : 'failed';
      if (ok) profileDocs.set(`${key}/${profileKey(ref)}`, doc);
      fetchProfiles(io, to, b);
    });
  };

  /** Sends an operator's request and follows it: resent after silence, timed out with its outcome unknown. */
  const submit = (io: Io, b: ManagerBelief, id: number, fields: Fields, label: string, fk: string, rule: (typeof RULES)[keyof typeof RULES], cancelMsec?: number) => {
    sent.set(id, { to: componentKey(fields.target_system, fields.target_component), fields, heard: io.now, first: io.now, cancelMsec });
    b.requests[id] = { operation: label, function: fk, stage: 'SENT', result: 'UNKNOWN' };
    io.send('PAYLOAD_OPERATION_REQUEST', fields, rule);
    watch(io, id);
    io.after(TIMEOUT_MS, () => {
      if (waiting(id)) Object.assign(b.requests[id], { stage: 'TIMED_OUT', result: 'UNKNOWN' }); // its outcome is unknown
    });
  };

  /** A profile operation, built only from a verified profile that the function's catalogue entry binds. */
  const profileRequest = (io: Io, key: string, b: ManagerBelief, action: Extract<ClientAction, { profile: unknown }>) => {
    const { profile: pr, payloadId, functionId } = action;
    const fk = `${payloadId}/${functionId}`;
    const entry = catalogues[key].doc?.payloads.find((p: any) => p.payloadId === payloadId)?.functions.find((f: any) => f.functionId === functionId);
    const docs = (entry?.capabilityProfiles ?? []).map((r: any) => profileDocs.get(`${key}/${profileKey(r)}`)).filter(Boolean);
    const role = 'action' in pr ? 'request' : 'read' in pr ? 'read' : 'write';
    const ids = 'action' in pr ? { action_id: pr.action } : { property_id: 'read' in pr ? pr.read : pr.write };
    const t = declaring(docs, ids);
    const b2 = t && binding(t, role);
    const label = `PROFILE ${t ? (t.action ? t.action.name : `${role} ${t.property.name}`) : 'action' in pr ? `action ${pr.action}` : `${role} property ${ids.property_id}`}`;
    const input = pr.input === undefined ? [] : utf8(canonical(pr.input));
    // A value that does not fit cannot be sent through this exchange, so the form refuses it.
    const why = b.manifest !== 'supported' || !b2 ? 'no verified profile declares it' : input.length > IO_BYTES ? `its input is ${input.length} bytes, over ${IO_BYTES}` : undefined;
    if (why) return void (b.withheld ??= []).push(`${label} of function ${fk}: ${why}`);
    const id = ++requestId;
    const fields = {
      ...operationFields(io, key, b.functions[fk], id, payloadId, functionId, 'PROFILE'),
      profile_version: t!.doc.profileVersion, action_id: ids.action_id ?? 0, property_id: ids.property_id ?? 0, binding_id: b2.bindingId,
      input_len: input.length, input: [...input, ...Array(IO_BYTES - input.length).fill(0)],
    };
    submit(io, b, id, fields, label, fk, RULES.profileRequest, t!.action?.cancellable ? t!.action.cancelResponseMsec : undefined);
  };

  /** A cancel of an earlier request, stamped like a request; it waits the declared bound plus the round trip, or its own timeout. */
  const cancel = (io: Io, id: number) => {
    const s = sent.get(id);
    if (!s) return;
    const b = belief[s.to];
    const f = s.fields;
    const basis = clocks[s.to].basis;
    const at = timeOn(s.to, basis, io.now, f.payload_id, b.functions[`${f.payload_id}/${f.function_id}`]?.instanceEpoch);
    const time = at ? at.usec - BigInt(at.uncertaintyUsec) : 0n;
    s.cancelTime = time;
    b.requests[id].cancel = 'SENT';
    io.send('PAYLOAD_OPERATION_CANCEL', {
      request_time_usec: time, time_basis: at ? basis : 'UNKNOWN', valid_for_msec: VALID_FOR_MS, request_id: id, session_id: f.session_id,
      payload_id: f.payload_id, function_id: f.function_id, target_system: f.target_system, target_component: f.target_component,
      requester_system_id: decl.systemId, requester_component_id: decl.componentId,
    }, RULES.cancel);
    io.after((s.cancelMsec ?? TIMEOUT_MS) + ROUND_TRIP_MS, () => {
      if (s.cancelTime === time && b.requests[id].cancel === 'SENT') b.requests[id].cancel = 'UNKNOWN';
    });
  };

  /** The latest CONTROL_STATUS of each system's system manager, by system ID, and of each component about itself, by `system/component`. */
  const systemControl = new Map<number, Control>();
  const ownControl = new Map<string, Control>();
  /** The result of the operator's latest control request to each manager. */
  const controlRequests = new Map<string, string>();
  /** The GCS whose request for control of each manager was refused and passed to this one, shown to the operator. */
  const takeoverAsks = new Map<string, number>();
  const controlOf = (key: string): Pick<ManagerBelief, 'control'> => {
    const own = ownControl.get(key);
    const system = systemControl.get(Number(key.split('/')[0]));
    const c = own?.main || !system ? own : system;
    if (!c && !controlRequests.has(key)) return {};
    return { control: {
      gcsMain: c?.main ?? 0, from: c === own ? 'Payload Manager' : 'system manager', takeoverAllowed: c?.takeover ?? false,
      ...(controlRequests.has(key) && { request: controlRequests.get(key) }), ...(takeoverAsks.has(key) && { takeoverAskedBy: takeoverAsks.get(key) }),
    } };
  };

  return {
    id: decl.id, name: decl.name, role: 'Client', tx: endpoint(decl.systemId, decl.componentId),
    belief: (nowMs) => Object.fromEntries(Object.entries(belief).map(([key, b]) => {
      const lease = b.lease === 'held' && nowMs > catalogues[key].leaseFromMs! + 3 * LEASE_PERIOD_MS ? 'expired' : b.lease;
      return [key, {
      ...b,
      time: clocks[key].basis === 'UNIX_UTC' ? 'trusted UTC' as const
        : Object.entries(b.functions).some(([fk, f]) => timeOn(key, clocks[key].basis, nowMs, fk.split('/')[0], f.instanceEpoch)) ? 'TIMESYNC estimate' as const : 'no usable basis' as const,
      lease,
      functions: Object.fromEntries(Object.entries(b.functions).map(([fk, f]) => {
        const now = (r: Report) => timeOn(key, r.time_basis, nowMs, r.payload_id, r.instance_epoch);
        const state = view(states[`${key}/${fk}`] ?? {}, now);
        if (b.manifest !== 'supported') return [fk, { ...f, state: frozen(state) }];
        // A missing or stale catalogue leaves the inventory unknown.
        const inventory = lease === 'held' ? inventories[key]?.[fk] : undefined;
        const measured = recordsOf(`${key}/${fk}/PAYLOAD_MEASUREMENT/`);
        return [fk, {
          ...f, state: { ...state, ...shownWith(state, traits(f), landed.get(Number(key.split('/')[0]))) },
          ...(f.capabilityFlags.includes('PAYLOAD_CAPABILITY_FLAGS_RESOURCE') ? { resource: resourceView(resources[`${key}/${fk}`], now) } : {}),
          ...(f.capabilityFlags.includes('PAYLOAD_CAPABILITY_FLAGS_INHIBIT') ? { inhibitions: inhibitionsView(recordsOf(`${key}/${fk}/PAYLOAD_INHIBIT/`), measured, inventory, lease === 'held', now) } : {}),
          ...(f.capabilityFlags.includes('PAYLOAD_CAPABILITY_FLAGS_MEASUREMENT') ? { measurements: measurementsView(measured, inventory, now) } : {}),
        }];
      })),
      ...noReturnPath(key, b, nowMs),
      ...pendingOf(key),
      ...controlOf(key),
    }];
    })),
    start() {},
    act(action: ClientAction, io, manager = Object.keys(belief)[0]) {
      if ('command' in action) return command(io, action.command, manager);
      if ('cancel' in action) return cancel(io, action.cancel);
      if ('control' in action) {
        const b = belief[manager];
        if (!b) return;
        // MAV_CMD_REQUEST_OPERATOR_CONTROL is a development.xml command: without a supported manifest it is not sent either.
        if (b.manifest !== 'supported') return void (b.withheld ??= []).push(`MAV_CMD_REQUEST_OPERATOR_CONTROL to ${manager}`);
        const [system, component] = manager.split('/').map(Number);
        controlRequests.set(manager, 'SENT');
        return io.send('COMMAND_LONG', {
          target_system: system, target_component: component, command: mavlink20.MAV_CMD_REQUEST_OPERATOR_CONTROL,
          param1: action.control === 'request' ? 1 : 0, param2: action.allowTakeover === false ? 0 : 1, param3: 10, param4: decl.systemId,
        }, RULES.requestControl);
      }
      if ('resend' in action) {
        const earlier = sent.get(action.resend);
        if (earlier) io.send('PAYLOAD_OPERATION_REQUEST', earlier.fields, RULES.repeat);
        if (earlier) earlier.heard = io.now;
        return;
      }
      const [key, b] = [manager, belief[manager]];
      if (!b) return;
      if ('profile' in action) return profileRequest(io, key, b, action);
      const fk = `${action.payloadId}/${action.functionId}`;
      const f = b.functions[fk];
      const operation = action.operation.replace('PAYLOAD_OPERATION_', '') as Operation;
      // Without a supported manifest: only a generic stop that the PAYLOAD_INFO of a function without PROTECTIVE advertises.
      if (b.manifest !== 'supported' && !(f && stopOf(operation, traits(f)) && traits(f).flags.has(operation))) {
        (b.withheld ??= []).push(`${operation} of function ${fk}`);
        return;
      }
      const id = ++requestId;
      const fields = operationFields(io, key, f, id, action.payloadId, action.functionId, operation);
      const stop = stopOf(operation, f && traits(f));
      const declared = catalogues[key].doc?.payloads.find((p: any) => p.payloadId === action.payloadId)?.functions.find((e: any) => e.functionId === action.functionId)
        ?.genericOperations?.[operation === 'RUN_SELF_TEST' ? 'self-test' : operation.toLowerCase()];
      submit(io, b, id, fields, operation, fk, !fields.request_time_usec ? (stop ? RULES.stopWithoutBasis : RULES.requestWithoutBasis) : b.manifest === 'supported' ? RULES.request : RULES.stopOnly,
        declared?.cancellable && !stop ? declared.cancelResponseMsec : undefined);
    },
    receive(m, io) {
      const from = m._header;
      const key = componentKey(from.srcSystem, from.srcComponent);
      const known = belief[key];
      heard.set(key, io.now);
      if (m._name === 'COMMAND_LONG' && m.command === mavlink20.MAV_CMD_REQUEST_OPERATOR_CONTROL && m.target_system === decl.systemId && [0, decl.componentId].includes(m.target_component)) {
        // A refused request for control of a component this GCS controls: acknowledged, and shown to the operator, who decides.
        takeoverAsks.set(key, m.param4);
        return io.send('COMMAND_ACK', { command: m.command, result: mavlink20.MAV_RESULT_ACCEPTED, target_system: from.srcSystem, target_component: from.srcComponent }, RULES.takeoverRefused);
      }
      if (m._name === 'EXTENDED_SYS_STATE') {
        const state = Object.keys(mavlink20).find((k) => k.startsWith('MAV_LANDED_STATE_') && mavlink20[k] === m.landed_state);
        return void (state ? landed.set(from.srcSystem, state) : landed.delete(from.srcSystem));
      }
      if (m._name === 'CONTROL_STATUS') {
        const s = readStatus(m);
        if (s.systemManager) systemControl.set(from.srcSystem, s.control);
        else ownControl.set(key, s.control);
        if (s.control.takeover || s.control.main !== decl.systemId) takeoverAsks.delete(key); // answered: takeover allowed, or control gone
        return;
      }
      if (m._name === 'HEARTBEAT' && !known) {
        belief[key] = { manifest: 'unknown', time: 'no usable basis', lease: 'none', functions: {}, requests: {} };
        clocks[key] = { probes: 0 };
        catalogues[key] = { polls: new Map() };
        awaitingMetadata.add(key);
        request(io, from, mavlink20.MAVLINK_MSG_ID_COMPONENT_METADATA);
      }
      if (!known) return;
      if (catalogues[key].ftp?.(m)) return;
      const f = display(m);
      const c = clocks[key];
      if (f.time_basis) c.basis = String(f.time_basis).replace('PAYLOAD_TIME_BASIS_', '');
      if (m._name === 'TIMESYNC') {
        // An estimate is taken only from the reporting component's own answer, addressed to this Client, to its latest probe.
        const { tc1, ts1 } = values(m) as { tc1: bigint; ts1: bigint };
        if (!forMe(m) || !tc1 || ts1 !== c.sent?.ts1) return;
        const epochs = Object.fromEntries([...adopted].filter(([k]) => k.startsWith(`${key}/`)).map(([k, e]) => [k.slice(key.length + 1), String(e)]));
        c.estimate = estimate(c.sent.ms, io.now, tc1, epochs);
        c.sent = undefined;
      } else if (m._name === 'COMMAND_ACK' && forMe(m) && m.command === mavlink20.MAV_CMD_REQUEST_OPERATOR_CONTROL) {
        if (controlRequests.has(key)) controlRequests.set(key, display(m).result!.toString().replace('MAV_RESULT_', ''));
      } else if (m._name === 'COMMAND_ACK' && forMe(m) && m.command === mavlink20.MAV_CMD_REQUEST_MESSAGE && awaitingMetadata.delete(key)) {
        // shortcut: the first REQUEST_MESSAGE ack is taken as the COMPONENT_METADATA one.
        if (m.result === mavlink20.MAV_RESULT_ACCEPTED) awaitingGeneral.add(key);
        // No general metadata: catalogue support is unknown, but the status still names the release.
        else request(io, from, mavlink20.MAVLINK_MSG_ID_PAYLOAD_CATALOGUE_STATUS, [0, 0, ++requestId, SESSION]);
      } else if (m._name === 'COMMAND_ACK' && forMe(m) && m.command === mavlink20.MAV_CMD_REQUEST_MESSAGE && queries[key]?.now) {
        answered(io, key, m.result);
      } else if (m._name === 'COMPONENT_METADATA' && awaitingGeneral.delete(key)) {
        // The general metadata file is always read over MAVLink FTP (PM #catalogue-retrieval).
        catalogues[key].ftp = ftpDownload(io, me, { system: from.srcSystem, component: from.srcComponent }, String(f.uri).slice('mftp://'.length), (bytes) => {
          catalogues[key].ftp = undefined;
          try {
            const types = bytes && crc32(bytes) === m.file_crc ? JSON.parse(new TextDecoder().decode(bytes)).metadataTypes ?? [] : [];
            known.catalogueUri = types.find((t: any) => t.type === CATALOGUE_TYPE)?.uri;
            const events = types.find((t: any) => t.type === EVENTS_TYPE)?.uri;
            if (events) {
              eventState[key] = { uri: events, usable: new Map() };
              known.events = { metadata: 'not read', bindings: {}, shown: [], requested: [], lost: [], setAside: [] };
            }
          } catch { /* unreadable: catalogue support is unknown */ }
          request(io, from, mavlink20.MAVLINK_MSG_ID_PAYLOAD_CATALOGUE_STATUS, [0, 0, ++requestId, SESSION]);
        });
      } else if (m._name === 'PAYLOAD_CATALOGUE_STATUS' && (forMe(m) || m.target_system === 0)) {
        known.manifest = supported.includes(f.definition_manifest_sha256 as string) ? 'supported' : 'unsupported';
        if (known.manifest === 'supported') known.catalogue = f.catalogue_state as string;
        if (known.managerEpoch !== undefined && known.managerEpoch !== f.manager_epoch) {
          // The manager restarted: it holds no records, so no outstanding request will be answered, and the epoch order is forgotten.
          for (const [id, s] of sent) if (s.to === key && waiting(id)) restartedSince.add(id);
          for (const k of adopted.keys()) if (k.startsWith(`${key}/`)) forgotten.add(k);
          for (const [rule, fields] of installed) if (rule.startsWith(`${key}/`)) io.send('COMMAND_LONG', fields, RULES.reinstall);
          // Its event sequence restarts too: the next CURRENT_EVENT_SEQUENCE sets the baseline, and no earlier event can come.
          if (eventState[key]) {
            eventState[key].last = undefined;
            known.events!.lost.push(...known.events!.requested.splice(0));
          }
        }
        known.managerEpoch = f.manager_epoch as string;
        const answersMe = m.requester_system_id === decl.systemId && m.requester_component_id === decl.componentId
          && m.session_id === SESSION && m.request_id === requestId && !operatorQueries.has(requestId) && !catalogues[key].polls.has(m.request_id);
        if (answersMe && known.manifest === 'supported') request(io, from, mavlink20.MAVLINK_MSG_ID_PAYLOAD_INFO);
        const cat = catalogues[key];
        const mine = m.requester_system_id === decl.systemId && m.requester_component_id === decl.componentId && m.session_id === SESSION;
        const pollSentMs = mine ? cat.polls.get(m.request_id) : undefined;
        // The catalogue and its lease (PM #catalogue-status-and-the-inventory-lease).
        const s = named(m);
        const available = s.catalogue_state === 'AVAILABLE';
        if (available) cat.status = s;
        const file = known.catalogueFile;
        const validated = available && file && cat.status && fileKey(s) === fileKey(cat.status) && file.revision === s.catalogue_revision && file.crc === s.catalogue_file_crc;
        if (!validated && known.lease === 'held') known.lease = 'stale';
        if (pollSentMs !== undefined) {
          cat.polls.delete(m.request_id);
          if (validated && io.now - pollSentMs <= LEASE_PERIOD_MS) {
            known.lease = 'held';
            cat.leaseFromMs = pollSentMs;
            io.after(pollSentMs + LEASE_PERIOD_MS - io.now, () => poll(io, from));
          }
        }
        if (available && !validated && known.catalogueUri && known.manifest === 'supported' && cat.downloading !== fileKey(s)) {
          if (!cat.downloading && !cat.ftp) download(io, from, known);
        }
      } else if (known.manifest !== 'supported' && !['PAYLOAD_INFO', 'PAYLOAD_STATE', 'PAYLOAD_OPERATION_STATUS'].includes(m._name)) {
        // Without a supported manifest digest no other payload message is interpreted.
      } else if (m._name === 'EVENT' && known.events && (m.destination_system === 0 || forMe(m))) {
        event(io, key, m);
      } else if (m._name === 'CURRENT_EVENT_SEQUENCE' && known.events) {
        const es = eventState[key];
        // The first one, or one after a reset, sets the baseline; a newer one names events missed since the last seen.
        if (es.last !== undefined && !(m.flags & mavlink20.MAV_EVENT_CURRENT_SEQUENCE_FLAGS_RESET) && newer(m.sequence, es.last)) requestEvents(io, key, (es.last + 1) & 0xffff, m.sequence);
        if (es.last === undefined || m.flags & mavlink20.MAV_EVENT_CURRENT_SEQUENCE_FLAGS_RESET || newer(m.sequence, es.last)) es.last = m.sequence;
      } else if (m._name === 'RESPONSE_EVENT_ERROR' && known.events && forMe(m)) {
        const ev = known.events;
        const asked = ev.requested.indexOf(m.sequence);
        if (asked >= 0) ev.lost.push(...ev.requested.splice(asked, 1));
      } else if (m._name === 'PAYLOAD_INFO') {
        if (epoch(io, key, from, m, false) !== 'use') return;
        const fk = `${m.payload_id}/${m.function_id}`;
        const limited = known.manifest !== 'supported';
        const isNew = !limited && known.functions[fk]?.descriptorRevision === undefined; // not yet read in full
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
        if (isNew && m.capability_flags & mavlink20.PAYLOAD_CAPABILITY_FLAGS_RESOURCE) request(io, from, mavlink20.MAVLINK_MSG_ID_PAYLOAD_RESOURCE, [m.payload_id, m.function_id]);
      } else if (m._name === 'PAYLOAD_RESOURCE') {
        const k = `${key}/${m.payload_id}/${m.function_id}`;
        if (known.functions[`${m.payload_id}/${m.function_id}`] && epoch(io, key, from, m, false) === 'use') resources[k] = observeResource(resources[k], named(m));
      } else if (m._name === 'PAYLOAD_INHIBIT' || m._name === 'PAYLOAD_MEASUREMENT') {
        const fk = `${m.payload_id}/${m.function_id}`;
        if (!known.functions[fk] || epoch(io, key, from, m, false) !== 'use') return;
        const k = `${key}/${fk}/${m._name}/${m._name === 'PAYLOAD_INHIBIT' ? m.inhibit_id : m.measurement_id}`;
        records[k] = observeResource(records[k], named(m));
        arrived[k] = io.now;
      } else if (m._name === 'PAYLOAD_STATE') {
        const fk = `${m.payload_id}/${m.function_id}`;
        const fn = known.functions[fk];
        const report = named(m) as Report;
        if (!fn) return; // a report for a function not yet described is dropped; discovery queries it once described
        const current = freshness(report, (r) => timeOn(key, r.time_basis, io.now, r.payload_id, r.instance_epoch)) === 'current';
        const use = epoch(io, key, from, m, current);
        if (use === 'hold') held.set(`${key}/${fk}`, report);
        if (use === 'use') observe((states[`${key}/${fk}`] ??= {}), report, traits(fn));
      } else if (m._name === 'PAYLOAD_OPERATION_STATUS') {
        const s = named(m);
        const mine = sent.get(m.request_id);
        // Accepted only when the full status key matches the request; a final stage is never replaced.
        if (!mine || mine.to !== key || s.requester_system_id !== decl.systemId || s.requester_component_id !== decl.componentId) return;
        if (s.responder_system_id !== from.srcSystem || s.responder_component_id !== from.srcComponent) return;
        if (STATUS_KEY.some((k) => s[k] !== mine.fields[k]) || s.requested_instance_epoch !== mine.fields.instance_epoch) return;
        if (!validPair(s.stage as string, s.result as string, !!s.cancel_time_usec)) return; // discarded: the outcome stays unknown
        mine.heard = io.now;
        // A status of the Client's own request, within the round trip, names the live instance.
        const current = s.current_instance_epoch as bigint;
        const k = `${key}/${m.payload_id}`;
        if (mine.probe && probes.get(k) === m.request_id) probes.delete(k);
        if (current && current !== adopted.get(k) && io.now - mine.first <= ROUND_TRIP_MS) adopt(io, key, from, m.payload_id, current);
        if (mine.probe) return; // a probe's answer is never shown to the operator
        const r = known.requests[m.request_id];
        if (FINAL.includes(r.stage)) return;
        if (s.cancel_time_usec) {
          // A refusal is applied only when it answers the latest cancel; CANCELLING and final stages whatever cancel they carry.
          const refusal = !FINAL.includes(s.stage as string) && s.stage !== 'CANCELLING';
          if (refusal && s.cancel_time_usec !== mine.cancelTime) return;
          r.cancel = refusal ? s.result as string : s.stage as string;
          if (refusal) return;
        }
        Object.assign(r, { stage: s.stage, result: s.result });
        // The simulator's reading: a PROFILE_MISMATCH means the description it holds is old, so it reads PAYLOAD_INFO again.
        if (s.result === 'PROFILE_MISMATCH') request(io, from, mavlink20.MAVLINK_MSG_ID_PAYLOAD_INFO, [m.payload_id, m.function_id]);
        if (s.output_len) r.output = f.output as string;
        if (s.result === 'PREEMPTED' && known.manifest === 'supported') {
          r.preempting = s.preempting_system_id ? `${s.preempting_system_id}/${s.preempting_component_id} by ${s.preempting_change_source}` : `${s.preempting_change_source}`;
        }
      }
    },
  };
}
