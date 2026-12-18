// Profile events: the events a capability profile binds to the Events interface, their 32-bit IDs, the
// events metadata file (libevents format) that defines them, and the EVENT arguments that carry them.
// GP #events; PM #event-bindings; https://mavlink.io/en/services/events.html
import type { FunctionDecl, PayloadDecl, PayloadManagerDecl } from './project.ts';
import type { Rule } from './rules.ts';

const GP = 'https://mavlink-m.dronecode.org/en/services/generic_payload.html';
const PM = 'https://mavlink-m.dronecode.org/en/services/payload_metadata.html';

export const EVENTS_TYPE = 4; // COMP_METADATA_TYPE_EVENTS
export const EVENTS_PATH = '/component_metadata/events.json';
/** EVENT.arguments bytes, the 12 the identity arguments take, and what libevents' default 25-byte limit leaves for data. */
export const ARGUMENT_BYTES = 40;
export const IDENTITY_BYTES = 12;
export const TOOLING_DATA_BYTES = 13;
/** How often a sender of events reports its latest sequence. The simulator's choice. */
export const CURRENT_SEQUENCE_MS = 2000;

export const EVENT_RULES = {
  event: {
    text: 'A bound profile event is sent as EVENT with the ID the catalogue’s eventScope gives, and payload_id, function_id and instance_epoch as its first three arguments. It only notifies: the condition is also reported as a state, an inhibition or a measurement.',
    href: `${GP}#events`,
  },
  sequence: {
    text: 'A Client finds missed events from each EVENT.sequence and from CURRENT_EVENT_SEQUENCE, allowing for the 16-bit wrap and for the reset flag after a restart.',
    href: `${GP}#events`,
    reading: `The simulator’s reading: the Events interface leaves the interval to the sender. Here the Payload Manager sends CURRENT_EVENT_SEQUENCE every ${CURRENT_SEQUENCE_MS / 1000} s with the latest sequence it sent (65535 before its first event, which is sequence 0), and the reset flag on the first one after each start.`,
  },
  request: { text: 'A Client asks for missed events with REQUEST_EVENT, and shows an event as lost when RESPONSE_EVENT_ERROR answers.', href: `${GP}#events` },
  resend: {
    text: 'The sender answers REQUEST_EVENT by sending each requested event again, unchanged, or RESPONSE_EVENT_ERROR for one no longer available.',
    href: `${GP}#events`,
    reading: 'The simulator’s reading: the Events interface leaves how many events a sender keeps to it. Here the Payload Manager keeps every event it sent since it last started.',
  },
  metadata: {
    text: 'The sending component lists COMP_METADATA_TYPE_EVENTS in its general metadata, without fileCrc when it can change, and its events metadata defines each bound event under its eventScope ID with the identity arguments first.',
    href: `${PM}#event-bindings`,
  },
  usable: {
    text: 'A Client uses a bound event only when the sending component’s events metadata defines it under its eventScope ID, with the identity arguments first and the remaining names and types matching dataSchema; an event that fails is unusable, and nothing else is affected.',
    href: `${PM}#validating-documents`,
  },
  data: {
    text: 'An event’s data fits in the 28 argument bytes after the identity arguments; data within 13 bytes works with the usual tooling, since libevents limits an event’s arguments to 25 bytes by default.',
    href: `${PM}#event-bindings`,
  },
} satisfies Record<string, Rule>;

export interface Arg { type: string; name: string }
const SIZE: Record<string, number> = { uint8_t: 1, int8_t: 1, uint16_t: 2, int16_t: 2, uint32_t: 4, int32_t: 4, float: 4, uint64_t: 8, int64_t: 8 };
export const IDENTITY: Arg[] = [{ type: 'uint16_t', name: 'payload_id' }, { type: 'uint16_t', name: 'function_id' }, { type: 'uint64_t', name: 'instance_epoch' }];

/** The profile's events that bind the events service. */
const bound = (doc: any): any[] => (doc.events ?? []).filter((e: any) => e.binding?.service === 'events');
export const eventKey = (doc: any, ev: any) => `${doc.profileId}/${doc.profileVersion}/${ev.eventId}`;

/** Each events-bound profile event of the payloads, with its function and profile. */
export const boundEvents = (payloads: PayloadDecl[]) =>
  payloads.flatMap((p) => p.functions.flatMap((f) => (f.profiles ?? []).flatMap((doc) => bound(doc).map((ev) => ({ p, f, doc, ev })))));

/**
 * Each bound profile event's EVENT.id at the component: its component ID in the top 8 bits and a 24-bit sub-ID,
 * numbered from 1 in declaration order. The same profile event on several functions keeps one ID.
 */
export function eventIds(componentId: number, payloads: PayloadDecl[]): Map<string, number> {
  const ids = new Map<string, number>();
  for (const { doc, ev } of boundEvents(payloads)) if (!ids.has(eventKey(doc, ev))) ids.set(eventKey(doc, ev), componentId * 2 ** 24 + ids.size + 1);
  return ids;
}

/** The eventScope of a function's reference to `doc`: each bound event's ID. */
export const eventScope = (doc: any, ids: Map<string, number>) => {
  const scope = Object.fromEntries(bound(doc).map((ev) => [ev.eventId, { id: ids.get(eventKey(doc, ev))! }]));
  return Object.keys(scope).length ? scope : undefined;
};

/** The argument type of a dataSchema property: the smallest integer type its range fits, a float for a number; undefined for anything else. */
function argType(s: any): string | undefined {
  if (s?.type === 'number') return 'float';
  if (s?.type !== 'integer') return undefined;
  const [min, max] = [s.minimum ?? -(2 ** 63), s.maximum ?? 2 ** 64];
  if (min >= 0) return max <= 0xff ? 'uint8_t' : max <= 0xffff ? 'uint16_t' : max <= 0xffffffff ? 'uint32_t' : 'uint64_t';
  return min >= -0x80 && max <= 0x7f ? 'int8_t' : min >= -0x8000 && max <= 0x7fff ? 'int16_t' : min >= -0x80000000 && max <= 0x7fffffff ? 'int32_t' : 'int64_t';
}

/** An event's data arguments, in dataSchema's order; a type is undefined where the property cannot be an argument. */
export const dataArgs = (ev: any): { type?: string; name: string }[] =>
  Object.entries(ev.dataSchema?.properties ?? {}).map(([name, s]) => ({ type: argType(s), name }));
export const eventDataBytes = (ev: any) => dataArgs(ev).reduce((n, a) => n + (SIZE[a.type!] ?? 0), 0);

/** The events metadata file a Payload Manager serves: every bound event under its sub-ID. */
export function eventsMetadata(componentId: number, payloads: PayloadDecl[]) {
  const ids = eventIds(componentId, payloads);
  const events: Record<string, unknown> = {};
  for (const { doc, ev } of boundEvents(payloads)) {
    events[String(ids.get(eventKey(doc, ev))! % 2 ** 24)] ??= {
      name: ev.eventId.toLowerCase().replace(/[^a-z0-9_]/g, '_'), message: ev.name, description: ev.description,
      arguments: [...IDENTITY, ...dataArgs(ev)],
    };
  }
  return { version: 2, components: { [componentId]: { namespace: 'payload_manager', event_groups: { default: { events } } } } };
}

/** The definition of event `id` in an events metadata document. */
export const defined = (meta: any, id: number): { name: string; arguments: Arg[] } | undefined =>
  Object.values(meta?.components?.[String(Math.floor(id / 2 ** 24))]?.event_groups ?? {})
    .map((g: any) => g.events?.[String(id % 2 ** 24)]).find(Boolean);

/** Whether the definition carries `ev` of a bound profile: identity arguments first, then its data arguments by name and kind. */
export function definesEvent(def: { arguments: Arg[] } | undefined, ev: any): boolean {
  const args = def?.arguments ?? [];
  const data = dataArgs(ev);
  const kind = (t?: string) => (t === 'float' || t === 'double' ? 'number' : t && /int\d+_t$/.test(t) ? 'integer' : t);
  return args.length === IDENTITY.length + data.length
    && IDENTITY.every((a, i) => args[i].name === a.name && args[i].type === a.type)
    && data.every((a, i) => args[IDENTITY.length + i].name === a.name && kind(args[IDENTITY.length + i].type) === kind(a.type));
}

/** EVENT.arguments: each value little-endian in order, padded with zeros to 40 bytes. */
export function packArgs(args: Arg[], values: Record<string, unknown>): number[] {
  const view = new DataView(new ArrayBuffer(ARGUMENT_BYTES));
  let at = 0;
  for (const { type, name } of args) {
    const v = values[name] ?? 0;
    if (type === 'float') view.setFloat32(at, Number(v), true);
    else if (SIZE[type] === 8) view[type === 'int64_t' ? 'setBigInt64' : 'setBigUint64'](at, BigInt(v as number), true);
    else (view as any)[`set${type.startsWith('u') ? 'Uint' : 'Int'}${SIZE[type] * 8}`](at, Number(v), true);
    at += SIZE[type];
  }
  return Array.from(new Uint8Array(view.buffer));
}

/** The values EVENT.arguments carries; 64-bit ones as BigInt. */
export function unpackArgs(args: Arg[], bytes: number[]): Record<string, number | bigint> {
  const view = new DataView(Uint8Array.from(bytes.slice(0, ARGUMENT_BYTES)).buffer);
  const out: Record<string, number | bigint> = {};
  let at = 0;
  for (const { type, name } of args) {
    out[name] = type === 'float' ? view.getFloat32(at, true)
      : SIZE[type] === 8 ? view[type === 'int64_t' ? 'getBigInt64' : 'getBigUint64'](at, true)
        : (view as any)[`get${type.startsWith('u') ? 'Uint' : 'Int'}${SIZE[type] * 8}`](at, true);
    at += SIZE[type];
  }
  return out;
}

/** Why a manager's bound events cannot be sent: data that is no argument, or that does not fit after the identity arguments. */
export function eventRefusals(m: PayloadManagerDecl): { text: string; rule: Rule }[] {
  return boundEvents(m.payloads).flatMap(({ p, f, ev }: { p: PayloadDecl; f: FunctionDecl; ev: any }) => {
    const where = `${m.name}, ${p.label}: ${f.label}'s event ${ev.eventId}`;
    const odd = dataArgs(ev).filter((a) => !a.type).map((a) => a.name);
    if (odd.length) return [{ text: `${where} declares ${odd.join(', ')}, which is not an integer or a number, so it cannot be an EVENT argument.`, rule: EVENT_RULES.data }];
    const n = eventDataBytes(ev);
    return n > ARGUMENT_BYTES - IDENTITY_BYTES ? [{ text: `${where} carries ${n} bytes of data, over the ${ARGUMENT_BYTES - IDENTITY_BYTES} left after the identity arguments.`, rule: EVENT_RULES.data }] : [];
  });
}
