// The numbers the simulator chose where the specification leaves them open, in one leaf module
// that the About page can import without the engine.
/** Link speed when the Project sets none: a common telemetry-radio and UART rate. The simulator's choice. */
export const DEFAULT_BPS = 57600;
/** Bits on the Connector per frame byte: 8N1 serial framing, as PM's 9600 bit/s ≈ 960 bytes/s. */
export const BITS_PER_BYTE = 10;

/** The Client's verification period for the catalogue lease, also each poll's response timeout. The simulator's choice. */
export const LEASE_PERIOD_MS = 10000;
/** How long a request stays valid, from its stamp. */
export const VALID_FOR_MS = 5000;
// The docs leave these to the application (GP #lost-replies-and-one-way-links).
/** Silence after which a Client resends a request that has no final status, identical and under the same key. */
export const RETRY_MS = 2500;
/** When a request with no final status ends, with its outcome unknown. */
export const TIMEOUT_MS = 2 * VALID_FOR_MS;
/** The round-trip allowance, and the bounded time that caps the probe backoff (GP #instance-changes gives 60 s as an example). */
export const ROUND_TRIP_MS = 1000;
export const BOUNDED_MS = 60000;
/** Silence after which the Client tells its operator that nothing comes back. The simulator's reading: three missed HEARTBEATs; GP sets no threshold. */
export const SILENCE_MS = 3000;

/** PAYLOAD_STATE validity, and its renewal at intervals of at most half of it, as GP's Non-Safe State Kept Current draws them. */
export const VALID_MS = 3000;
export const RENEW_MS = 1000;

/** The Payload Manager's periodic budget share and reply window (see STREAM_RULES). */
export const BUDGET_SHARE = 0.5;
export const REPLY_WINDOW_MS = 2000;
