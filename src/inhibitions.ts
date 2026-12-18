// Inhibitions and measurements: the rules behind PAYLOAD_INHIBIT and PAYLOAD_MEASUREMENT, the
// simulator's numbers for them, step 13's INHIBITED check, and how a Client shows each record
// against the catalogue inventory. GP #report-renewal-and-display, #incomplete-exchanges,
// #querying-and-streaming-reports, #processing-order; PM #binding-entries-to-functions.
import type { Reading } from './clock.ts';
import type { Fields } from './codec.ts';
import { freshness, type Report } from './beliefs.ts';
import type { Operation } from './lifecycle.ts';
import type { Rule } from './rules.ts';

const GP = 'https://mavlink-m.dronecode.org/en/services/generic_payload.html';
const PM = 'https://mavlink-m.dronecode.org/en/services/payload_metadata.html';

const NUMBERS =
  'The simulator’s numbers: the specification lets the Payload Manager choose each report’s validity. Here a PAYLOAD_INHIBIT is valid for 10 s and renewed every 5 s, ' +
  'and a PAYLOAD_MEASUREMENT is valid for 500 ms, as the Monitoring sequence draws it.';
/** PAYLOAD_INHIBIT validity, renewed at half of it. */
export const INHIBIT_VALID_MS = 10000;
export const INHIBIT_RENEW_MS = INHIBIT_VALID_MS / 2;
export const MEASUREMENT_VALID_MS = 500;
/** How long a Client waits for a query's replies before it names the missing records: GP's example reply window. */
export const REPLY_WAIT_MS = 2000;

export const INHIBIT_RULES = {
  reported: { text: 'The Payload Manager reports every inhibition the catalogue lists during each instance epoch, on each change, and renews each one at intervals of at most half its validity, from the reserve.', href: `${GP}#report-renewal-and-display`, reading: NUMBERS },
  inhibited: { text: 'Step 13 rejects a request INHIBITED when an active or indeterminate inhibition prevents it and its catalogue entry lists the operation in prevents. A stop is never rejected, and a disarm or deactivate of a protective function only while the inhibition’s current report is ACTIVE.', href: `${GP}#processing-order` },
  inhibitQuery: { text: 'An accepted query is answered with one PAYLOAD_INHIBIT for every matching current inhibition.', href: `${GP}#querying-and-streaming-reports`, reading: NUMBERS },
  measurementQuery: { text: 'An accepted query is answered with one PAYLOAD_MEASUREMENT for every matching current measurement.', href: `${GP}#querying-and-streaming-reports`, reading: NUMBERS },
  measurementChange: { text: 'A measurement value is sent only on request or schedule; outside the schedule only when its validity or health changes, from the reserve, at most once per half its valid_for_msec, with its latest value.', href: `${GP}#querying-and-streaming-reports`, reading: NUMBERS },
  missing: { text: 'A Client checks a query’s replies against the catalogue inventory and requests a missing record by its full selectors; it repeats the wildcard only when it cannot name the record.', href: `${GP}#incomplete-exchanges` },
  narrowed: { text: 'A wildcard query answered TEMPORARILY_REJECTED is narrowed, for example to one function, rather than repeated.', href: `${GP}#incomplete-exchanges` },
  deviceLost: {
    text: 'Silence never shows that an inhibition is clear or a function healthy: a listed record that is missing or stale is never current.', href: `${GP}#monitoring`,
    reading: 'The simulator’s reading of a point the specification does not settle: whether a Payload Manager that loses its device keeps renewing. Here it has nothing new to observe, so it sends no new report of the function, renewals included, as the Monitoring sequence draws it.',
  },
  inventory: { text: 'A function that advertises INHIBIT or MEASUREMENT lists its inventory in its catalogue entry, with the payload-inhibit or payload-measurement service binding.', href: `${PM}#binding-entries-to-functions` },
} satisfies Record<string, Rule>;

/** The catalogue's prevents vocabulary for each generic operation (SCH inhibition.prevents). */
const PREVENTS: Partial<Record<Operation, string>> = { ARM: 'arm', DISARM: 'disarm', ACTIVATE: 'activate', DEACTIVATE: 'deactivate', RESET: 'reset', RUN_SELF_TEST: 'self-test' };

/** Whether an inhibition in `state` (short name) that lists `prevents` keeps `op` from running; `activeOnly` for a protective disarm or deactivate. */
export const prevents = (op: Operation, prevented: unknown[], state: string, activeOnly: boolean) =>
  prevented.includes(PREVENTS[op]) && (state === 'ACTIVE' || (!activeOnly && (state === 'UNKNOWN' || state === 'FAULT')));

/** One function's inventory, from its catalogue entry. */
export interface Inventory {
  inhibitions: { inhibitId: number; label: string }[];
  measurements: { measurementId: number; label: string }[];
}

type Now = (r: Report) => Reading | undefined;
const fresh = (r: Fields, now: Now) => freshness(r as Report, now);

/**
 * What the Client shows of a function's inhibitions: each listed record, missing until reported, and
 * any unrecognised one. `inventory` is undefined while the catalogue is missing or stale.
 */
export function inhibitionsView(reports: Record<string, Fields>, measured: Record<string, Fields>, inventory: Inventory | undefined, leaseHeld: boolean, now: Now) {
  const records: Record<string, Record<string, unknown>> = {};
  for (const i of inventory?.inhibitions ?? []) records[i.inhibitId] = { label: i.label, freshness: 'missing' };
  for (const [id, r] of Object.entries(reports)) {
    const listed = !!inventory?.inhibitions.some((i) => String(i.inhibitId) === id);
    const m = r.measurement_id ? measured[String(r.measurement_id)] : undefined;
    records[id] = {
      ...records[id], state: r.inhibit_state, reason: r.inhibit_reason, freshness: fresh(r, now),
      ...(!listed && inventory ? { unrecognised: true } : {}),
      // A countdown is shown, never trusted: only a current CLEAR report clears the inhibition.
      ...(r.measurement_role === 'REMAINING_UNTIL_CLEAR' ? { countdown: m && m.measurement_validity === 'VALID' && fresh(m, now) === 'current' ? m.value : 'unknown' } : {}),
    };
  }
  const current = (id: string) => records[id]?.freshness === 'current';
  // GP: every listed record has a current CLEAR report, no other current report is anything else, and the inventory is leased.
  const allClear = !!inventory && leaseHeld
    && inventory.inhibitions.every((i) => current(String(i.inhibitId)) && records[i.inhibitId].state === 'CLEAR')
    && Object.keys(records).every((id) => !current(id) || records[id].state === 'CLEAR');
  return { inventory: inventory ? 'known' : 'unknown', records, allClear };
}

/** What the Client shows of a function's measurements: each listed one, not reported until it is, with its value only when VALID. */
export function measurementsView(reports: Record<string, Fields>, inventory: Inventory | undefined, now: Now) {
  const out: Record<string, Record<string, unknown>> = {};
  for (const m of inventory?.measurements ?? []) out[m.measurementId] = { label: m.label, freshness: 'not reported' };
  for (const [id, r] of Object.entries(reports)) {
    out[id] = {
      ...out[id], kind: r.measurement_kind, validity: r.measurement_validity, health: r.health, freshness: fresh(r, now),
      ...(r.measurement_validity === 'VALID' ? { value: r.value } : {}),
      ...(inventory && !inventory.measurements.some((m) => String(m.measurementId) === id) ? { unrecognised: true } : {}),
    };
  }
  return out;
}
