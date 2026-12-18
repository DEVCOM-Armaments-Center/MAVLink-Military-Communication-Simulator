// Inhibitions and measurements: the rules behind PAYLOAD_INHIBIT and PAYLOAD_MEASUREMENT, the
// simulator's numbers for them, step 13's INHIBITED check, and how a Client shows each record
// against the catalogue inventory. GP #report-renewal-and-display, #incomplete-exchanges,
// #querying-and-streaming-reports, #processing-order; PM #binding-entries-to-functions.
import type { Reading } from './clock.ts';
import type { Fields } from './codec.ts';
import { freshness, type Report } from './beliefs.ts';
import type { Operation } from './lifecycle.ts';
import { GP, PM, type Rule } from './rules.ts';


const NUMBERS =
  'Numbers that the simulator selected: the specification lets the Payload Manager set the validity of each report. In the simulator, a PAYLOAD_INHIBIT is valid for 10 s and renewed every 5 s. ' +
  'A PAYLOAD_MEASUREMENT is valid for 500 ms, as the Monitoring sequence shows.';
/** PAYLOAD_INHIBIT validity, renewed at half of it. */
export const INHIBIT_VALID_MS = 10000;
export const INHIBIT_RENEW_MS = INHIBIT_VALID_MS / 2;
export const MEASUREMENT_VALID_MS = 500;
/** How long a Client waits for a query's replies before it names the missing records: GP's example reply window. */
export const REPLY_WAIT_MS = 2000;

export const INHIBIT_RULES = {
  reported: { text: 'The Payload Manager reports each inhibition that the catalogue lists during each instance epoch, and on each change. It renews each one from the reserve, at intervals of not more than half of its validity.', href: `${GP}#report-renewal-and-display`, reading: NUMBERS },
  inhibited: { text: 'Step 13 rejects a request with INHIBITED when an active or indeterminate inhibition prevents it, and the catalogue entry of the inhibition lists the operation in prevents. The Payload Manager never rejects a stop. It rejects a disarm or deactivate of a protective function only while the current report of the inhibition is ACTIVE.', href: `${GP}#processing-order` },
  inhibitQuery: { text: 'The Payload Manager answers an accepted query with one PAYLOAD_INHIBIT for each current inhibition that matches.', href: `${GP}#querying-and-streaming-reports`, reading: NUMBERS },
  measurementQuery: { text: 'The Payload Manager answers an accepted query with one PAYLOAD_MEASUREMENT for each current measurement that matches.', href: `${GP}#querying-and-streaming-reports`, reading: NUMBERS },
  measurementChange: { text: 'The Payload Manager sends a measurement value only on request or on schedule. Outside the schedule, it sends it only when its validity or health changes. It then sends the latest value from the reserve, not more than one time in each half of its valid_for_msec.', href: `${GP}#querying-and-streaming-reports`, reading: NUMBERS },
  missing: { text: 'A Client compares the replies to a query with the catalogue inventory. It requests a missing record by its full selectors. It repeats the wildcard only when it cannot name the record.', href: `${GP}#incomplete-exchanges` },
  narrowed: { text: 'If a wildcard query receives TEMPORARILY_REJECTED, the Client makes the query narrower, for example to one function. It does not repeat the same query.', href: `${GP}#incomplete-exchanges` },
  deviceLost: {
    text: 'When there is no report, the Client never shows an inhibition as clear or a function as healthy. A listed record that is missing or stale is never current.', href: `${GP}#monitoring`,
    reading: 'Simulator interpretation: the specification does not tell if a Payload Manager continues to renew reports after it loses its device. In the simulator, it has no new data, so it sends no new report of the function and no renewals. The Monitoring sequence shows this.',
  },
  inventory: { text: 'If a function advertises INHIBIT or MEASUREMENT, its catalogue entry lists its inventory, with the payload-inhibit or payload-measurement service binding.', href: `${PM}#binding-entries-to-functions` },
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
