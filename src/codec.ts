// Encodes and decodes real MAVLink 2 frames with the generated library, and names
// enum values for display.
import { MAVLink20Processor, mavlink20 } from './mavlink.ts';

export type Fields = Record<string, unknown>;

/** A party's MAVLink identity and outgoing sequence number. */
export function endpoint(systemId: number, componentId: number) {
  return new MAVLink20Processor(null, systemId, componentId);
}

/**
 * Packs one message from `fields` (missing fields are 0) and advances the sequence. An enum
 * field may be given by its short entry name, such as `ARMED` for `activation_state`.
 */
export function encode(tx: any, name: string, fields: Fields): number[] {
  const M = mavlink20.messages[name.toLowerCase()];
  const m = new M();
  const value = (f: string) => {
    const v = fields[f] ?? zero(m, f);
    if (typeof v !== 'string' || !enumOf(name, f)) return v;
    return v.startsWith('?') ? Number(v.slice(1)) : enumValue(`${enumOf(name, f)}_${v}`); // ?n: a value the enum does not define
  };
  const frame: number[] = new M(...m.fieldnames.map((f: string) => wire(value(f)))).pack(tx);
  tx.seq = (tx.seq + 1) & 0xff;
  return frame;
}

/** The zero of a field, by its packing format: 0n for 64-bit, '' for a char or byte array. */
function zero(m: any, field: string): unknown {
  const formats = m._format.slice(1).match(/\d*[a-zA-Z]/g);
  const f = formats[m.order_map[m.fieldnames.indexOf(field)]];
  return /[qQ]$/.test(f) ? 0n : /s$/.test(f) ? '' : 0;
}

const wire = (v: unknown) => (typeof v === 'bigint' ? [Number(v & 0xffffffffn), Number(v >> 32n)] : v);

/** Parses one complete frame. Throws on anything but exactly one good message. */
export function parse(frame: number[]): any {
  const messages = new MAVLink20Processor(null, 0, 0).parseBuffer(Uint8Array.from(frame));
  if (messages?.length !== 1 || messages[0]._id === mavlink20.MAVLINK_MSG_ID_BAD_DATA) {
    throw new Error(`bad frame: ${messages?.[0]?._reason ?? 'incomplete'}`);
  }
  return messages[0];
}

/** Raw field values of a parsed message, with 64-bit fields as BigInt. */
export function values(m: any): Fields {
  return Object.fromEntries(m.fieldnames.map((f: string) => [f, Array.isArray(m[f]) ? (BigInt(m[f][1]) << 32n) | BigInt(m[f][0] >>> 0) : m[f]]));
}

// The enum of each field, by field name (or MESSAGE.field where names clash), for the messages the simulator sends.
const ENUMS: Record<string, string> = {
  type: 'MAV_TYPE', autopilot: 'MAV_AUTOPILOT', system_status: 'MAV_STATE', command: 'MAV_CMD', result: 'MAV_RESULT',
  catalogue_state: 'PAYLOAD_CATALOGUE_STATE', time_basis: 'PAYLOAD_TIME_BASIS', function_type: 'PAYLOAD_FUNCTION_TYPE',
  payload_category: 'PAYLOAD_CATEGORY', activation_pattern: 'PAYLOAD_ACTIVATION_PATTERN',
  operation: 'PAYLOAD_OPERATION', stage: 'PAYLOAD_OPERATION_STAGE', 'PAYLOAD_OPERATION_STATUS.result': 'PAYLOAD_OPERATION_RESULT',
  availability: 'PAYLOAD_AVAILABILITY', activation_state: 'PAYLOAD_ACTIVATION_STATE', health: 'PAYLOAD_HEALTH',
  data_quality: 'PAYLOAD_DATA_QUALITY', change_source: 'PAYLOAD_CHANGE_SOURCE', preempting_change_source: 'PAYLOAD_CHANGE_SOURCE',
  self_activation: 'PAYLOAD_SELF_ACTIVATION', severity: 'MAV_SEVERITY',
  resource_state: 'PAYLOAD_RESOURCE_STATE', inhibit_state: 'PAYLOAD_INHIBIT_STATE', inhibit_reason: 'PAYLOAD_INHIBIT_REASON',
  measurement_role: 'PAYLOAD_INHIBIT_MEASUREMENT_ROLE', measurement_kind: 'PAYLOAD_MEASUREMENT_KIND', measurement_validity: 'PAYLOAD_MEASUREMENT_VALIDITY',
};
const enumOf = (message: string, field: string): string | undefined => ENUMS[`${message}.${field}`] ?? ENUMS[field];
const BITMASKS: Record<string, string> = { base_mode: 'MAV_MODE_FLAG', capability_flags: 'PAYLOAD_CAPABILITY_FLAGS', measurement_flags: 'PAYLOAD_MEASUREMENT_FLAGS' };
const BYTES = new Set(['definition_manifest_sha256', 'payload', 'arguments']); // payload: FILE_TRANSFER_PROTOCOL's; arguments: EVENT's

/** The value of an enum entry, by its full name. */
export function enumValue(name: string): number {
  const v = mavlink20[name];
  if (typeof v !== 'number' || name.endsWith('_ENUM_END')) throw new Error(`unknown enum entry ${name}`);
  return v;
}

/** The entry name of `value` in `enumType`, or undefined for a value the enum does not define. */
export function enumName(enumType: string, value: number): string | undefined {
  return entries(enumType).find((k) => mavlink20[k] === value);
}

// An enum's entries are the keys between the previous enum's _ENUM_END and its own, so that
// PAYLOAD_OPERATION never claims PAYLOAD_OPERATION_STAGE's entries.
const ENTRIES = new Map<string, string[]>();
function entries(enumType: string): string[] {
  if (!ENTRIES.has(enumType)) {
    const keys = Object.keys(mavlink20);
    const end = keys.indexOf(`${enumType}_ENUM_END`);
    let start = end;
    while (start > 0 && !keys[start - 1].endsWith('_ENUM_END')) start--;
    ENTRIES.set(enumType, keys.slice(start, end).filter((k) => k.startsWith(`${enumType}_`)));
  }
  return ENTRIES.get(enumType)!;
}

/** Raw field values, with each enum field as its short entry name (`ARMED`), or `?<value>` for one the enum does not define. */
export function named(m: any): Fields {
  const raw = values(m);
  for (const [f, v] of Object.entries(raw)) {
    const e = enumOf(m._name, f);
    if (e) raw[f] = enumName(e, v as number)?.slice(e.length + 1) ?? `?${v}`;
  }
  return raw;
}

/** Field values for display: enum names, flag names, hex digests, labels without padding. */
export function display(m: any): Fields {
  const raw = values(m);
  const out: Fields = {};
  for (const [f, v] of Object.entries(raw)) {
    const e = enumOf(m._name, f);
    if (e) out[f] = enumName(e, v as number) ?? `${v} (unknown)`; // an unknown value is shown as unknown, never corrected
    else if (BITMASKS[f]) out[f] = flagNames(BITMASKS[f], v as number);
    else if (f === 'input' || f === 'output') out[f] = new TextDecoder().decode(Uint8Array.from(Array.from(v as string, (c) => c.charCodeAt(0)).slice(0, raw[`${f}_len`] as number))); // canonical JSON
    else if (BYTES.has(f)) out[f] = Array.from(v as string, (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
    else if (typeof v === 'string') out[f] = v.replace(/\0+$/, '');
    else if (typeof v === 'bigint') out[f] = v.toString();
    else out[f] = v;
  }
  if (m._name === 'COMMAND_LONG' && [mavlink20.MAV_CMD_REQUEST_MESSAGE, mavlink20.MAV_CMD_SET_MESSAGE_INTERVAL].includes(raw.command)) {
    const id = raw.param1 as number;
    out.param1 = `${id} (${mavlink20.map[id] ? new mavlink20.map[id].type()._name : 'unknown message'})`;
  }
  return out;
}

function flagNames(bitmask: string, v: number): string {
  if (!v) return '0';
  const bits = Array.from({ length: 32 }, (_, i) => 2 ** i).filter((bit) => Math.floor(v / bit) % 2);
  return bits.map((bit) => enumName(bitmask, bit) ?? `${bit} (unknown)`).join(' | ');
}

/** A MAVLink component's key in maps and beliefs: `system/component`. */
export const componentKey = (system: unknown, component: unknown) => `${system}/${component}`;
