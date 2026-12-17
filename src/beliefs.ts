// A Client's belief about one function's PAYLOAD_STATE: the newest report with its own
// freshness, and the non-safe state it keeps in view after it becomes stale.
// GP #report-renewal-and-display, #incomplete-exchanges; XML PAYLOAD_STATE.valid_for_msec.
import { utcUsec } from './clock.ts';
import type { Fields } from './codec.ts';
import { type State, type Traits, keptCurrent } from './lifecycle.ts';

export type Freshness = 'current' | 'stale' | 'unknown age';

/** One PAYLOAD_STATE as the Client keeps it: raw values, with enum fields as short names. */
export type Report = Fields & { activation_state: State; time_basis: string };

export interface StateBelief {
  latest?: Report;
  /** The most recent report of a kept-current condition other than UNKNOWN, until a newer report ends it. */
  inView?: Report;
}

/** Whether `r` is newer than `than`: a later sequence in the same instance (modulo 2^32), or a later instance. */
function newer(r: Report, than: Report | undefined): boolean {
  if (!than) return true;
  if (r.instance_epoch !== than.instance_epoch) return (r.instance_epoch as bigint) > (than.instance_epoch as bigint);
  const d = ((r.report_sequence as number) - (than.report_sequence as number)) >>> 0;
  return d !== 0 && d < 2 ** 31;
}

/** Takes in a received report; a report no newer than the one held changes nothing. */
export function observe(b: StateBelief, r: Report, traits: Traits): void {
  if (!newer(r, b.latest)) return;
  b.latest = r;
  if (r.activation_state === 'UNKNOWN') return; // neither replaces nor ends the view
  b.inView = keptCurrent(r.activation_state, traits) ? r : undefined;
}

/** A report's freshness at virtual time `nowMs`. shortcut: trusted UTC on both sides only; ticket 06 brings TIMESYNC. */
export function freshness(r: Report, nowMs: number): Freshness {
  const uncertainty = r.time_uncertainty_usec as number;
  if (r.time_basis !== 'UNIX_UTC' || !r.observation_time_usec || !r.valid_for_msec || uncertainty === 0xffffffff) return 'unknown age';
  const age = utcUsec(nowMs) - (r.observation_time_usec as bigint);
  if (age < -BigInt(uncertainty)) return 'unknown age'; // observed later than this clock by more than the uncertainty
  return age + BigInt(uncertainty) <= BigInt(r.valid_for_msec as number) * 1000n ? 'current' : 'stale';
}

/** What the belief panel shows. */
export function view(b: StateBelief, nowMs: number) {
  if (!b.latest) return { freshness: 'missing' as const };
  const r = b.latest;
  const shown = {
    activationState: r.activation_state, availability: r.availability, health: r.health,
    selfActivation: r.self_activation,
    changeSource: r.change_source, changeRequester: r.change_requester_system_id ? `${r.change_requester_system_id}/${r.change_requester_component_id}` : 'none',
    freshness: freshness(r, nowMs),
  };
  const kept = b.inView;
  if (!kept || (kept === r && shown.freshness === 'current')) return shown;
  return { ...shown, keptInView: { activationState: kept.activation_state, freshness: freshness(kept, nowMs) } };
}

/** Takes in a received PAYLOAD_RESOURCE: the newest report is held, by the same ordering as PAYLOAD_STATE. */
export const observeResource = (held: Fields | undefined, r: Fields): Fields => (newer(r as Report, held as Report | undefined) ? r : held!);

/** What the belief panel shows of a function's PAYLOAD_RESOURCE, with its own freshness. XML PAYLOAD_RESOURCE. */
export function resourceView(r: Fields | undefined, nowMs: number) {
  if (!r) return { freshness: 'missing' as const, available: false };
  const count = (n: unknown) => (n === 0xffffffff ? 'unknown' : (n as number));
  const fresh = freshness(r as Report, nowMs);
  return {
    resourceState: r.resource_state as string, remaining: count(r.remaining_count), capacity: count(r.capacity),
    replenishmentEpoch: r.replenishment_epoch as number, freshness: fresh,
    // A missing, stale, or age-unknown resource report is never treated as available.
    available: r.resource_state === 'AVAILABLE' && fresh === 'current',
  };
}
