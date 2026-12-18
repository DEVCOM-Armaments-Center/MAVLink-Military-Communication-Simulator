// A Client's belief about one function's PAYLOAD_STATE: the newest report with its own
// freshness, and the non-safe state it keeps in view after it becomes stale.
// GP #report-renewal-and-display, #incomplete-exchanges; XML PAYLOAD_STATE.valid_for_msec.
import type { Reading } from './clock.ts';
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

/** The time now on a report's own clock, as the Client knows it; undefined when it has no usable time basis for it. */
export type Now = (r: Report) => Reading | undefined;

/** A report's freshness. Its age counts both uncertainties, and is never inferred from its arrival. */
export function freshness(r: Report, now: Now): Freshness {
  const at = now(r);
  if (!at || !r.observation_time_usec || !r.valid_for_msec || r.time_uncertainty_usec === 0xffffffff) return 'unknown age';
  const uncertainty = BigInt((r.time_uncertainty_usec as number) + at.uncertaintyUsec);
  const age = at.usec - (r.observation_time_usec as bigint);
  if (age < -uncertainty) return 'unknown age'; // observed later than this clock by more than the combined uncertainty
  return age + uncertainty <= BigInt(r.valid_for_msec as number) * 1000n ? 'current' : 'stale';
}

/** What the belief panel shows. */
export function view(b: StateBelief, now: Now) {
  if (!b.latest) return { freshness: 'missing' as const };
  const r = b.latest;
  const shown = {
    activationState: r.activation_state, availability: r.availability, health: r.health,
    selfActivation: r.self_activation,
    changeSource: r.change_source, changeRequester: r.change_requester_system_id ? `${r.change_requester_system_id}/${r.change_requester_component_id}` : 'none',
    freshness: freshness(r, now),
  };
  const kept = b.inView;
  if (!kept || (kept === r && shown.freshness === 'current')) return shown;
  return { ...shown, keptInView: { activationState: kept.activation_state, freshness: freshness(kept, now) } };
}

/** Takes in a received PAYLOAD_RESOURCE: the newest report is held, by the same ordering as PAYLOAD_STATE. */
export const observeResource = (held: Fields | undefined, r: Fields): Fields => (newer(r as Report, held as Report | undefined) ? r : held!);

/** What the belief panel shows of a function's PAYLOAD_RESOURCE, with its own freshness. XML PAYLOAD_RESOURCE. */
export function resourceView(r: Fields | undefined, now: Now) {
  if (!r) return { freshness: 'missing' as const, available: false };
  const count = (n: unknown) => (n === 0xffffffff ? 'unknown' : (n as number));
  const fresh = freshness(r as Report, now);
  return {
    resourceState: r.resource_state as string, remaining: count(r.remaining_count), capacity: count(r.capacity),
    replenishmentEpoch: r.replenishment_epoch as number, freshness: fresh,
    // A missing, stale, or age-unknown resource report is never treated as available.
    available: r.resource_state === 'AVAILABLE' && fresh === 'current',
  };
}
