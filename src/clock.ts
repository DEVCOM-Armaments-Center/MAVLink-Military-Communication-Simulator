// Every party's clock. shortcut: every party has trusted UTC, read off the virtual clock;
// ticket 06 brings monotonic-only managers and TIMESYNC estimates.

/** UTC at virtual time 0: 2027-01-01T00:00:00Z, in microseconds. */
const START_USEC = 1798761600000000n;

export const utcUsec = (nowMs: number) => START_USEC + BigInt(Math.round(nowMs * 1000));
/** Virtual milliseconds of a UTC timestamp. */
export const msOfUtc = (usec: bigint) => Number(usec - START_USEC) / 1000;

/** Clock error a Payload Manager tolerates on a request's stamp (GP processing order, step 9). */
export const TOLERANCE_MS = 1000;
/** time_uncertainty_usec the Payload Manager puts on its reports. */
export const REPORT_UNCERTAINTY_USEC = 1000;
