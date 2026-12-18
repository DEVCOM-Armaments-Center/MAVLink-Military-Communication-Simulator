// What a sequence diagram row shows: the message's name and one short status cue. Everything
// else about a message (fields, bytes, rule) belongs in the detail area.
import type { LogEntry } from './engine.ts';
import { describe } from './ftp.ts';

/** `bad` marks a refusal, a failure or a loss; the cue's text says which, so colour is never the only signal. */
export interface Row { name: string; cue?: string; bad?: boolean }

const short = (v: unknown) => String(v).replace(/^(MAV_RESULT|MAV_CMD|PAYLOAD_[A-Z]+_(STATE|STAGE|RESULT|SOURCE)|PAYLOAD_OPERATION)_/, '');
const BAD = /^(DENIED|FAILED|UNSUPPORTED|TEMPORARILY_REJECTED|REJECTED|TIMED_OUT|EXPIRED|PREEMPTED|STALE_INSTANCE|WRONG_STATE)$/;

export function row(e: LogEntry): Row {
  if (e.lost) return { ...row({ ...e, lost: undefined }), cue: `lost: ${e.lost}`, bad: true };
  const f = e.fields as Record<string, any>;
  const cue = (c: unknown, bad = BAD.test(short(c))) => ({ name: e.name, cue: short(c), bad });
  switch (e.name) {
    case 'COMMAND_LONG':
      if (f.command === 'MAV_CMD_REQUEST_OPERATOR_CONTROL') return { name: short(f.command), cue: f.param1 ? `request for ${f.param4}` : `release by ${f.param4}` };
      return { name: short(f.command), cue: String(f.param1).replace(/^\d+ \((.*)\)$/, '$1') };
    case 'CONTROL_STATUS': return { name: e.name, cue: f.gcs_main ? `GCS ${f.gcs_main} in control` : 'no GCS in control' };
    case 'COMMAND_ACK': return cue(f.result);
    case 'PAYLOAD_OPERATION_REQUEST': return cue(f.operation);
    case 'PAYLOAD_OPERATION_STATUS': {
      // A cancel ends CANCELLED, CANCELLED: one word, and not a failure, since only the Client's cancel leads there.
      const result = f.result === 'PAYLOAD_OPERATION_RESULT_UNKNOWN' || short(f.result) === short(f.stage) ? '' : `, ${short(f.result)}`;
      return { ...cue(`${short(f.stage)}${result}`), bad: BAD.test(short(f.stage)) || (!!result && !result.endsWith('SUCCESS')) };
    }
    case 'PAYLOAD_OPERATION_CANCEL': return cue(`request ${f.request_id}`, false);
    case 'PAYLOAD_STATE': return cue(f.activation_state);
    case 'PAYLOAD_CATALOGUE_STATUS': return cue(f.catalogue_state);
    case 'PAYLOAD_RESOURCE': return cue(f.resource_state);
    case 'PAYLOAD_INHIBIT': return cue(`${f.inhibit_id} ${short(f.inhibit_state)}`, false);
    case 'PAYLOAD_MEASUREMENT': {
      const validity = String(f.measurement_validity).replace('PAYLOAD_MEASUREMENT_VALIDITY_', '');
      return cue(`${f.measurement_id} ${validity === 'VALID' ? `= ${+Number(f.value).toPrecision(4)}` : validity}`, false);
    }
    case 'FILE_TRANSFER_PROTOCOL': return { name: e.name, cue: describe(f.payload), bad: /^NAK/.test(describe(f.payload)) };
    case 'COMPONENT_METADATA': return { name: e.name, cue: f.uri };
    case 'EVENT':
    case 'CURRENT_EVENT_SEQUENCE': return cue(`seq ${f.sequence}`, false);
    case 'REQUEST_EVENT': return cue(f.first_sequence === f.last_sequence ? `seq ${f.first_sequence}` : `seq ${f.first_sequence}–${f.last_sequence}`, false);
    case 'RESPONSE_EVENT_ERROR': return cue(`seq ${f.sequence} unavailable`, true);
    case 'EXTENDED_SYS_STATE': return cue(['UNDEFINED', 'ON_GROUND', 'IN_AIR', 'TAKEOFF', 'LANDING'][f.landed_state] ?? f.landed_state, false);
    case 'STATUSTEXT': return cue(String(f.text).length > 28 ? `${String(f.text).slice(0, 27)}…` : f.text, false);
  }
  if (e.name.startsWith('Connector Fault: ')) return { name: 'Connector Fault', cue: fault(e.name.slice(17), f) };
  return { name: e.name };
}

/** A Connector Fault in the words of the control that applies it. */
function fault(kind: string, f: Record<string, any>) {
  const to = f.direction === 'uplink' ? 'the Payload Manager' : f.direction === 'downlink' ? 'the Client' : 'either side';
  const link = !f.direction || f.direction === 'both' ? 'downlink and uplink' : f.direction;
  switch (kind) {
    case 'drop': case 'delay': case 'duplicate': return `${kind} the next message to ${to}`;
    case 'link-down': return `${link} stopped`;
    case 'link-up': return `${link} started`;
    case 'restart': return 'Payload Manager restarts';
    case 'hot-swap': return `payload ${f.payloadId} hot-swapped`;
  }
  return kind;
}

/** One line for the row's accessible name and tooltip. */
export const rowText = (r: Row) => (r.cue ? `${r.name} · ${r.cue}` : r.name);
