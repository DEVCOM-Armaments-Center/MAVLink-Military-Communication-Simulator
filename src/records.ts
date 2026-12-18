// Request records: keyed by requester, session and request ID, in one space for every
// operation, answering repeats from the record. GP #repeated-requests-and-records.
import { type ManagerClock, TOLERANCE_MS } from './clock.ts';
import { type Fields, componentKey } from './codec.ts';

export interface RequestRecord {
  key: string;
  /** The request's raw field values, as received. */
  request: Fields;
  stop: boolean;
  receivedMs: number;
  /** The latest status sent for it, replayed to an identical repeat. */
  status?: Fields;
  /** Set once its status is final. */
  finalMs?: number;
}

export const keyOf = (r: Fields) => `${r.requester_system_id}/${r.requester_component_id}/${r.session_id}/${r.request_id}`;

/** A request's lifetime: its valid_for_msec, taken as 60000 ms when greater. */
const lifetimeMs = (r: Fields) => Math.min(Number(r.valid_for_msec), 60000);

// Record space per requester identity. The size is the application's choice (XML PAYLOAD_OPERATION_REQUEST).
export const SHARE = 16;

/** How a repeat compares with the recorded request. */
export type Repeat = 'identical' | 'profile-mismatch' | 'duplicate';

export function records(clock: ManagerClock) {
  const held = new Map<string, RequestRecord>();

  /** Whether the record is still kept at `nowMs`. A stop's record is kept until the instance epoch ends. */
  const kept = (rec: RequestRecord, nowMs: number) => {
    if (rec.stop || rec.finalMs === undefined) return true;
    // A request whose time cannot be placed on this clock is kept from its final status.
    const from = Math.max(rec.finalMs, clock.stampedMs(rec.request) ?? -Infinity);
    return nowMs <= from + lifetimeMs(rec.request);
  };
  /** Whether a record still counts against its requester's share. */
  const counts = (rec: RequestRecord, nowMs: number) => nowMs <= rec.receivedMs + lifetimeMs(rec.request) + TOLERANCE_MS;

  return {
    find(request: Fields, nowMs: number): RequestRecord | undefined {
      const rec = held.get(keyOf(request));
      if (rec && !kept(rec, nowMs)) held.delete(rec.key);
      return held.get(keyOf(request));
    },
    /** Records a request, or returns undefined when the requester's share has no room. */
    add(request: Fields, stop: boolean, nowMs: number): RequestRecord | undefined {
      const requester = componentKey(request.requester_system_id, request.requester_component_id);
      const used = [...held.values()].filter((r) => r.key.startsWith(`${requester}/`) && counts(r, nowMs)).length;
      // shortcut: records past their share time stay in one unbounded store per requester, never released early; add GP's store limit when a Scenario fills a store.
      if (used >= SHARE) return undefined;
      const rec: RequestRecord = { key: keyOf(request), request, stop, receivedMs: nowMs };
      held.set(rec.key, rec);
      return rec;
    },
    compare(rec: RequestRecord, repeat: Fields): Repeat {
      const differs = (f: string) => !same(rec.request[f], repeat[f]);
      if (differs('descriptor_revision') || differs('profile_version')) return 'profile-mismatch';
      const fields = Object.keys(repeat).filter((f) => f !== 'input');
      const n = Math.min(Number(repeat.input_len), 64);
      const input = (r: Fields) => String(r.input ?? "").slice(0, n);
      return fields.some(differs) || differs('input_len') || !same(input(rec.request), input(repeat)) ? 'duplicate' : 'identical';
    },
    /** Records end with their instance epoch, or all at a restart; `keep` names those that outlive it. */
    clear(keep: (r: RequestRecord) => boolean = () => false) {
      for (const r of [...held.values()]) if (!keep(r)) held.delete(r.key);
    },
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a, big) === JSON.stringify(b, big);
const big = (_: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);
