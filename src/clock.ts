// Every party's clock, read off the virtual clock. A Payload Manager has trusted UTC or a
// monotonic clock only; a Client has UTC, and estimates a monotonic-only manager's clock from
// TIMESYNC exchanges. GP #clock-estimates; XML PAYLOAD_TIME_BASIS.
// shortcut: a Payload Manager set to trusted UTC trusts every Client's UTC, and every Client its;
// a Client whose own UTC is not trusted needs a setting of its own.
import type { Fields } from './codec.ts';

/** UTC at virtual time 0: 2027-01-01T00:00:00Z, in microseconds. */
const START_USEC = 1798761600000000n;

export const utcUsec = (nowMs: number) => START_USEC + BigInt(Math.round(nowMs * 1000));
/** Virtual milliseconds of a UTC timestamp. */
export const msOfUtc = (usec: bigint) => Number(usec - START_USEC) / 1000;

/** Clock error a Payload Manager tolerates on a request's stamp (GP processing order, step 9). */
export const TOLERANCE_MS = 1000;
/** time_uncertainty_usec the Payload Manager puts on its reports. */
export const REPORT_UNCERTAINTY_USEC = 1000;

// The simulator's own numbers; the specification gives examples only (GP #clock-estimates).
/** How often a Client repeats its TIMESYNC exchange with a monotonic-only Payload Manager. */
export const PROBE_MS = 10000;
/** How long an estimate holds. */
export const ESTIMATE_LIFETIME_MS = 60000;
/** Allowance for the drift between the two clocks since the exchange, in parts per million. */
export const DRIFT_PPM = 100;

/** A Client's estimate of a monotonic-only Payload Manager's clock, from one TIMESYNC exchange. */
export interface Estimate {
  /** The manager's clock less the Client's own, its UTC, in microseconds. */
  offsetUsec: bigint;
  /** Half the round trip of the exchange it rests on. */
  halfTripUsec: number;
  madeMs: number;
  /** The instance epoch the Client had adopted for each payload when the exchange succeeded, by payload_id. */
  epochs: Record<string, string>;
}

/** The estimate from a probe sent at `sentMs` whose answer, carrying the manager's time `tc1` in nanoseconds, arrives at `nowMs`. */
export function estimate(sentMs: number, nowMs: number, tc1: bigint, epochs: Record<string, string>): Estimate {
  const halfTripUsec = Math.ceil((nowMs - sentMs) * 500);
  return { offsetUsec: tc1 / 1000n + BigInt(halfTripUsec) - utcUsec(nowMs), halfTripUsec, madeMs: nowMs, epochs };
}

/** A clock's time now as a Client knows it, with the Client's own uncertainty about it. */
export interface Reading {
  usec: bigint;
  uncertaintyUsec: number;
}

/**
 * The manager's clock now for one payload instance. Undefined once the estimate has run out, and
 * for any epoch but the one adopted when it was made: adopting a new epoch ends the estimate.
 */
export function estimated(e: Estimate | undefined, nowMs: number, payloadId: unknown, epoch: unknown): Reading | undefined {
  if (!e || nowMs - e.madeMs > ESTIMATE_LIFETIME_MS || e.epochs[String(payloadId)] !== String(epoch)) return undefined;
  return { usec: utcUsec(nowMs) + e.offsetUsec, uncertaintyUsec: e.halfTripUsec + Math.ceil(((nowMs - e.madeMs) * DRIFT_PPM) / 1000) };
}

/** A Payload Manager's clock setting. Monotonic only is the default. */
export type ClockKind = 'trusted-utc' | 'monotonic';

/**
 * A Payload Manager's clock: the basis of its reports, and the only basis on which it evaluates
 * requests. A monotonic clock counts microseconds since the manager started, at `startedMs`.
 * The simulator's choice: a trusted-UTC manager does not evaluate INSTANCE_MONOTONIC requests.
 */
export function managerClock(kind: ClockKind = 'monotonic', startedMs = 0) {
  const utc = kind === 'trusted-utc';
  const basis = utc ? 'UNIX_UTC' : 'INSTANCE_MONOTONIC';
  return {
    basis,
    usec: (nowMs: number) => (utc ? utcUsec(nowMs) : BigInt(Math.round((nowMs - startedMs) * 1000))),
    /** Virtual time at which a request was stamped, or undefined when its time cannot be placed on this clock. */
    stampedMs(r: Fields): number | undefined {
      if (r.time_basis !== basis || !r.request_time_usec) return undefined;
      return utc ? msOfUtc(r.request_time_usec as bigint) : Number(r.request_time_usec) / 1000 + startedMs;
    },
  };
}
export type ManagerClock = ReturnType<typeof managerClock>;
