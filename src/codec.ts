// Encodes and decodes real MAVLink 2 frames with the generated library, and names
// enum values for display.
import { MAVLink20Processor, mavlink20 } from './mavlink.ts';

export type Fields = Record<string, unknown>;

/** A party's MAVLink identity and outgoing sequence number. */
export function endpoint(systemId: number, componentId: number) {
  return new MAVLink20Processor(null, systemId, componentId);
}

/** Packs one message from `fields` (missing fields are 0) and advances the sequence. */
export function encode(tx: any, name: string, fields: Fields): number[] {
  const M = mavlink20.messages[name.toLowerCase()];
  const frame: number[] = new M(...new M().fieldnames.map((f: string) => wire(fields[f] ?? 0))).pack(tx);
  tx.seq = (tx.seq + 1) & 0xff;
  return frame;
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

// The enum of each field, by field name, for the messages the simulator sends.
const ENUMS: Record<string, string> = {
  type: 'MAV_TYPE', autopilot: 'MAV_AUTOPILOT', system_status: 'MAV_STATE', command: 'MAV_CMD', result: 'MAV_RESULT',
  catalogue_state: 'PAYLOAD_CATALOGUE_STATE', time_basis: 'PAYLOAD_TIME_BASIS', function_type: 'PAYLOAD_FUNCTION_TYPE',
  payload_category: 'PAYLOAD_CATEGORY', activation_pattern: 'PAYLOAD_ACTIVATION_PATTERN',
};
const BITMASKS: Record<string, string> = { base_mode: 'MAV_MODE_FLAG', capability_flags: 'PAYLOAD_CAPABILITY_FLAGS' };
const BYTES = new Set(['definition_manifest_sha256']);

/** The value of an enum entry, by its full name. */
export function enumValue(name: string): number {
  const v = mavlink20[name];
  if (typeof v !== 'number' || name.endsWith('_ENUM_END')) throw new Error(`unknown enum entry ${name}`);
  return v;
}

/** The entry name of `value` in `enumName`, or undefined for a value the enum does not define. */
export function enumName(enumType: string, value: number): string | undefined {
  return Object.keys(mavlink20).find((k) => k.startsWith(`${enumType}_`) && !k.endsWith('_ENUM_END') && mavlink20[k] === value);
}

/** Field values for display: enum names, flag names, hex digests, labels without padding. */
export function display(m: any): Fields {
  const raw = values(m);
  const out: Fields = {};
  for (const [f, v] of Object.entries(raw)) {
    if (ENUMS[f]) out[f] = enumName(ENUMS[f], v as number) ?? `${v} (unknown)`; // an unknown value is shown as unknown, never corrected
    else if (BITMASKS[f]) out[f] = flagNames(BITMASKS[f], v as number);
    else if (BYTES.has(f)) out[f] = Array.from(v as string, (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
    else if (typeof v === 'string') out[f] = v.replace(/\0+$/, '');
    else if (typeof v === 'bigint') out[f] = v.toString();
    else out[f] = v;
  }
  if (m._name === 'COMMAND_LONG' && raw.command === mavlink20.MAV_CMD_REQUEST_MESSAGE) {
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
