// The Client's fixed protocol behaviour: discovery, the operator's requests, and its belief
// about each function (beliefs.ts holds the PAYLOAD_STATE belief model).
import { type Report, type StateBelief, observe, view } from './beliefs.ts';
import { CATALOGUE_RULES, CATALOGUE_TYPE, crc32 } from './catalogue.ts';
import { utcUsec } from './clock.ts';
import { type Fields, display, endpoint, named } from './codec.ts';
import type { Io, Party } from './engine.ts';
import { ftpDownload } from './ftp.ts';
import { traitsOf } from './lifecycle.ts';
import { mavlink20 } from './mavlink.ts';
import type { ClientAction, ClientDecl, ReportCommand } from './project.ts';
import { MANIFEST_SHA256 } from './release.ts';
import { RULES } from './rules.ts';

export interface ManagerBelief {
  manifest: 'supported' | 'unsupported' | 'unknown';
  catalogue?: string;
  /** The catalogue's URI, from the general metadata file. */
  catalogueUri?: string;
  /** The last catalogue downloaded and validated. */
  catalogueFile?: { revision: number; crc: number; bytes: number };
  /** The catalogue inventory lease (PM #catalogue-status-and-the-inventory-lease). */
  lease: 'none' | 'held' | 'stale' | 'expired';
  /** Keyed by `payload_id/function_id`. */
  functions: Record<string, FunctionBelief>;
  /** The Client's own operation requests to this manager, keyed by request_id, with the latest status it accepted. */
  requests: Record<string, { operation: string; function: string; stage: string; result: string; preempting?: string }>;
}
export interface FunctionBelief {
  instanceEpoch: string;
  descriptorRevision: number;
  payloadLabel: string;
  functionLabel: string;
  type: string;
  category: string;
  activationPattern: string;
  capabilityFlags: string;
  /** PAYLOAD_STATE as the Client shows it, with its freshness (beliefs.ts). */
  state?: ReturnType<typeof view>;
}

/** The Client's verification period for the catalogue lease, also each poll's response timeout. The simulator's choice. */
const LEASE_PERIOD_MS = 10000;
/** How long a request stays valid, from its stamp. */
const VALID_FOR_MS = 5000;
const FINAL = ['COMPLETED', 'FAILED', 'CANCELLED'];
// The fields of the status key, besides the requester and responder.
const STATUS_KEY = ['session_id', 'request_id', 'operation', 'payload_id', 'function_id', 'descriptor_revision', 'profile_version', 'action_id', 'property_id', 'binding_id'];

export function client(decl: ClientDecl): Party {
  /** Keyed by the manager's `system/component`. */
  const belief: Record<string, ManagerBelief> = {};
  const states: Record<string, StateBelief> = {}; // keyed by `manager/payload/function`
  const SESSION = 7; // shortcut: one fixed session per run; restarts and multiple Clients (tickets 08, 11) need fresh ones
  let requestId = 0;
  /** Every operation request sent, by request_id, so that a resend is identical. */
  const sent = new Map<number, { to: string; fields: Fields }>();
  const forMe = (m: any) => m.target_system === decl.systemId && m.target_component === decl.componentId;
  const request = (io: Io, to: any, messageId: number, params: number[] = []) => {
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

  /** Managers whose COMPONENT_METADATA is awaited after an ACCEPTED ack. */
  const awaitingGeneral = new Set<string>();
  /** Per manager: the latest AVAILABLE status, the file being downloaded, the lease's start, and outstanding lease polls by request_id. */
  const catalogues: Record<string, { status?: Fields; downloading?: string; leaseFromMs?: number; polls: Map<number, number>; ftp?: (m: any) => boolean }> = {};
  const fileKey = (s: Fields) => `${s.manager_epoch}/${s.catalogue_revision}/${s.catalogue_file_crc}/${s.payload_count}/${s.function_count}`;
  const me = { system: decl.systemId, component: decl.componentId };
  const poll = (io: Io, to: any) => {
    const key = `${to.srcSystem}/${to.srcComponent}`;
    catalogues[key].polls.set(++requestId, io.now);
    io.send('COMMAND_LONG', {
      target_system: to.srcSystem, target_component: to.srcComponent, command: mavlink20.MAV_CMD_REQUEST_MESSAGE,
      param1: mavlink20.MAVLINK_MSG_ID_PAYLOAD_CATALOGUE_STATUS, param4: requestId, param5: SESSION,
    }, CATALOGUE_RULES.lease);
  };
  /** Downloads the file the latest AVAILABLE status names, validates it against that status, then polls to confirm it. */
  const download = (io: Io, to: any, b: ManagerBelief) => {
    const key = `${to.srcSystem}/${to.srcComponent}`;
    const c = catalogues[key];
    const s = c.status!;
    c.downloading = fileKey(s);
    c.ftp = ftpDownload(io, me, { system: to.srcSystem, component: to.srcComponent }, b.catalogueUri!.slice('mftp://'.length), (bytes) => {
      c.ftp = undefined;
      if (!bytes) return void (c.downloading = undefined); // shortcut: no next series after three failed attempts
      // PM #validating-documents, checks 1, 3, 5 (without the per-entry match) and 6. shortcut: no schema check at the Client; the engine validates every published catalogue.
      let doc: any;
      try { doc = JSON.parse(new TextDecoder().decode(bytes)); } catch { doc = undefined; }
      const valid = doc && crc32(bytes) === s.catalogue_file_crc && doc.managerEpoch === String(s.manager_epoch) && doc.catalogueRevision === s.catalogue_revision
        && doc.definitionManifest?.sha256 === MANIFEST_SHA256 && doc.payloads.length === s.payload_count
        && doc.payloads.reduce((n: number, p: any) => n + p.functions.length, 0) === s.function_count;
      if (valid && c.status && fileKey(c.status) === c.downloading) {
        b.catalogueFile = { revision: s.catalogue_revision as number, crc: s.catalogue_file_crc as number, bytes: bytes.length };
      }
      c.downloading = undefined;
      poll(io, to); // confirms the file, or names the current one to fetch instead
    });
  };

  return {
    id: decl.id, name: decl.name, role: 'Client', tx: endpoint(decl.systemId, decl.componentId),
    belief: (nowMs) => Object.fromEntries(Object.entries(belief).map(([key, b]) => [key, {
      ...b,
      lease: b.lease === 'held' && nowMs > catalogues[key].leaseFromMs! + 3 * LEASE_PERIOD_MS ? 'expired' : b.lease,
      functions: Object.fromEntries(Object.entries(b.functions).map(([fk, f]) => [fk, { ...f, state: view(states[`${key}/${fk}`] ?? {}, nowMs) }])),
    }])),
    start() {},
    act(action: ClientAction, io) {
      if ('command' in action) return command(io, action.command);
      if ('resend' in action) {
        const earlier = sent.get(action.resend);
        if (earlier) io.send('PAYLOAD_OPERATION_REQUEST', earlier.fields, RULES.repeat);
        return;
      }
      // shortcut: the operator addresses the first manager the Client discovered; tickets 11 and 12 bring several.
      const [key, b] = Object.entries(belief)[0] ?? [];
      if (!b) return;
      const fk = `${action.payloadId}/${action.functionId}`;
      const f = b.functions[fk];
      const [system, component] = key.split('/').map(Number);
      const fields: Fields = {
        request_time_usec: utcUsec(io.now), time_basis: 'UNIX_UTC', valid_for_msec: VALID_FOR_MS,
        // A function not yet described still gets a request: a generic stop needs neither its instance nor its description.
        instance_epoch: BigInt(f?.instanceEpoch ?? 0), descriptor_revision: f?.descriptorRevision ?? 0,
        request_id: ++requestId, session_id: SESSION, payload_id: action.payloadId, function_id: action.functionId,
        target_system: system, target_component: component, requester_system_id: decl.systemId, requester_component_id: decl.componentId,
        operation: action.operation.replace('PAYLOAD_OPERATION_', ''),
        profile_version: 0, action_id: 0, property_id: 0, binding_id: 0, input_len: 0, // a generic operation
      };
      sent.set(requestId, { to: key, fields });
      b.requests[requestId] = { operation: fields.operation as string, function: fk, stage: 'SENT', result: 'UNKNOWN' };
      io.send('PAYLOAD_OPERATION_REQUEST', fields, RULES.request);
    },
    receive(m, io) {
      const from = m._header;
      const key = `${from.srcSystem}/${from.srcComponent}`;
      const known = belief[key];
      if (m._name === 'HEARTBEAT' && !known) {
        belief[key] = { manifest: 'unknown', lease: 'none', functions: {}, requests: {} };
        catalogues[key] = { polls: new Map() };
        awaitingMetadata.add(key);
        request(io, from, mavlink20.MAVLINK_MSG_ID_COMPONENT_METADATA);
      }
      if (!known) return;
      if (catalogues[key].ftp?.(m)) return;
      const f = display(m);
      if (m._name === 'COMMAND_ACK' && forMe(m) && m.command === mavlink20.MAV_CMD_REQUEST_MESSAGE && awaitingMetadata.delete(key)) {
        // shortcut: the first REQUEST_MESSAGE ack is taken as the COMPONENT_METADATA one.
        if (m.result === mavlink20.MAV_RESULT_ACCEPTED) awaitingGeneral.add(key);
        // No general metadata: catalogue support is unknown, but the status still names the release.
        else request(io, from, mavlink20.MAVLINK_MSG_ID_PAYLOAD_CATALOGUE_STATUS, [0, 0, ++requestId, SESSION]);
      } else if (m._name === 'COMPONENT_METADATA' && awaitingGeneral.delete(key)) {
        // The general metadata file is always read over MAVLink FTP (PM #catalogue-retrieval).
        catalogues[key].ftp = ftpDownload(io, me, { system: from.srcSystem, component: from.srcComponent }, String(f.uri).slice('mftp://'.length), (bytes) => {
          catalogues[key].ftp = undefined;
          try {
            if (bytes && crc32(bytes) === m.file_crc) known.catalogueUri = JSON.parse(new TextDecoder().decode(bytes)).metadataTypes?.find((t: any) => t.type === CATALOGUE_TYPE)?.uri;
          } catch { /* unreadable: catalogue support is unknown */ }
          request(io, from, mavlink20.MAVLINK_MSG_ID_PAYLOAD_CATALOGUE_STATUS, [0, 0, ++requestId, SESSION]);
        });
      } else if (m._name === 'PAYLOAD_CATALOGUE_STATUS' && (forMe(m) || m.target_system === 0)) {
        known.manifest = f.definition_manifest_sha256 === MANIFEST_SHA256 ? 'supported' : 'unsupported';
        known.catalogue = f.catalogue_state as string;
        const c = catalogues[key];
        const mine = m.requester_system_id === decl.systemId && m.requester_component_id === decl.componentId && m.session_id === SESSION;
        const pollSentMs = mine ? c.polls.get(m.request_id) : undefined;
        const answersMe = mine && m.request_id === requestId && !operatorQueries.has(requestId) && pollSentMs === undefined;
        if (answersMe && known.manifest === 'supported') request(io, from, mavlink20.MAVLINK_MSG_ID_PAYLOAD_INFO);
        // The catalogue and its lease (PM #catalogue-status-and-the-inventory-lease).
        const s = named(m);
        const available = s.catalogue_state === 'AVAILABLE';
        if (available) c.status = s;
        const file = known.catalogueFile;
        const validated = available && file && c.status && fileKey(s) === fileKey(c.status) && file.revision === s.catalogue_revision && file.crc === s.catalogue_file_crc;
        if (!validated && known.lease === 'held') known.lease = 'stale';
        if (pollSentMs !== undefined) {
          c.polls.delete(m.request_id);
          if (validated && io.now - pollSentMs <= LEASE_PERIOD_MS) {
            known.lease = 'held';
            c.leaseFromMs = pollSentMs;
            io.after(pollSentMs + LEASE_PERIOD_MS - io.now, () => poll(io, from));
          }
        }
        if (available && !validated && known.catalogueUri && known.manifest === 'supported' && c.downloading !== fileKey(s)) {
          if (!c.downloading) download(io, from, known);
        }
      } else if (known.manifest !== 'supported') {
        // Without a supported manifest digest the payload reports cannot be interpreted.
      } else if (m._name === 'PAYLOAD_INFO') {
        const fk = `${m.payload_id}/${m.function_id}`;
        const isNew = !known.functions[fk];
        known.functions[fk] = {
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
        const flags = fn.capabilityFlags === '0' ? [] : fn.capabilityFlags.split(' | ');
        observe((states[`${key}/${fk}`] ??= {}), named(m) as Report, traitsOf(flags, fn.activationPattern));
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
        if (s.result === 'PREEMPTED') {
          r.preempting = s.preempting_system_id ? `${s.preempting_system_id}/${s.preempting_component_id} by ${s.preempting_change_source}` : `${s.preempting_change_source}`;
        }
      }
    },
  };
}
