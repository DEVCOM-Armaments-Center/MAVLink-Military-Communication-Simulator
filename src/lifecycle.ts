// Lifecycle rules shared by the Payload Manager and the Client: what a function can report,
// which states are kept current, the lifecycle preconditions, and what an operation leads to.
// Pure functions of short enum names (ARMED, not PAYLOAD_ACTIVATION_STATE_ARMED).
// GP #lifecycle-preconditions, #stops, #report-renewal-and-display, #operations.

export type State = 'UNKNOWN' | 'DISARMED' | 'ARMING' | 'ARMED' | 'ACTIVATING' | 'ACTIVE' | 'INACTIVE' | 'DEACTIVATING' | 'COMPLETED';
export type Operation = 'NONE' | 'ARM' | 'DISARM' | 'ACTIVATE' | 'DEACTIVATE' | 'RESET' | 'RUN_SELF_TEST' | 'PROFILE';
export type Stop = 'DISARM' | 'DEACTIVATE';

/** What a function's PAYLOAD_INFO declares, as the lifecycle rules read it. */
export interface Traits {
  flags: Set<string>; // short PAYLOAD_CAPABILITY_FLAGS names: ARM, DISARM, PROTECTIVE…
  pattern: string; // short PAYLOAD_ACTIVATION_PATTERN name
}

/** Traits from PAYLOAD_CAPABILITY_FLAGS and PAYLOAD_ACTIVATION_PATTERN entry names. */
export const traitsOf = (flags: string[], pattern: string): Traits => ({
  flags: new Set(flags.map((f) => f.replace('PAYLOAD_CAPABILITY_FLAGS_', ''))),
  pattern: pattern.replace('PAYLOAD_ACTIVATION_PATTERN_', ''),
});

export const canReportArmed = (t: Traits) => t.flags.has('ARM') || t.flags.has('DISARM');
export const canReportActive = (t: Traits) => t.pattern === 'CONTINUOUS';

/** The state a function starts in. */
export const initialState = (t: Traits): State => (canReportArmed(t) ? 'DISARMED' : 'INACTIVE');

/** A generic DISARM or DEACTIVATE is a stop unless the function advertises PROTECTIVE. */
export const stopOf = (op: Operation, t: Traits | undefined): Stop | undefined =>
  (op === 'DISARM' || op === 'DEACTIVATE') && !t?.flags.has('PROTECTIVE') ? op : undefined;

/** The conditions under which the Payload Manager keeps PAYLOAD_STATE current, and a Client keeps it in view. */
export function keptCurrent(state: State, t: Traits): boolean {
  if (t.flags.has('SELF_ACTIVATING')) return true;
  if (t.flags.has('PROTECTIVE') && ['DISARMED', 'INACTIVE', 'COMPLETED', 'UNKNOWN'].includes(state)) return true;
  if (['ARMING', 'ARMED', 'ACTIVATING', 'ACTIVE', 'DEACTIVATING'].includes(state)) return true;
  return state === 'UNKNOWN' && (canReportArmed(t) || canReportActive(t));
}

/** The transitional state an operation puts the function in while it runs, counted from acceptance. */
export const transitional = (op: Operation): State | undefined =>
  ({ ARM: 'ARMING', ACTIVATE: 'ACTIVATING', DEACTIVATE: 'DEACTIVATING' } as const)[op as 'ARM'];

/** The state a function with nothing going on rests in. `spent`: its last unit is gone, so it has nothing left to do. */
export const resting = (t: Traits, armed: boolean, spent: boolean): State =>
  // After its last unit a function stays ARMED until it is disarmed, and only then reports COMPLETED.
  // shortcut: a protective function reports COMPLETED at once; ticket 10 brings that exception.
  armed ? 'ARMED' : spent ? 'COMPLETED' : initialState(t);

/** The state a successful operation leaves the function in. `spent`: its last unit is gone. */
export function outcome(op: Operation, t: Traits, before: State, spent = false): State {
  switch (op) {
    case 'ARM': return 'ARMED';
    case 'DISARM': return resting(t, false, spent);
    case 'DEACTIVATE': return canReportArmed(t) ? 'ARMED' : 'INACTIVE';
    case 'ACTIVATE':
      if (t.pattern === 'CONTINUOUS') return 'ACTIVE';
      return resting(t, canReportArmed(t), spent);
    default: return before; // RESET and RUN_SELF_TEST change no lifecycle state
  }
}

/** Whether a stop already has what it asks for: DISARMED or COMPLETED for a disarm, any resting state for a deactivate. */
export const stopReached = (stop: Stop, state: State) =>
  (stop === 'DISARM' ? ['DISARMED', 'COMPLETED'] : ['DISARMED', 'ARMED', 'INACTIVE', 'COMPLETED']).includes(state);

/** Whether an operation still on the device could undo a stop. */
export const undoes = (stop: Stop, op: Operation) => op === 'ACTIVATE' || (stop === 'DISARM' && op === 'ARM');

/** Whether a stop ends an outstanding operation (it never ends another stop, nor a deactivate an ARM). */
export const conflicts = (stop: Stop, op: Operation) => !(stop === 'DEACTIVATE' && op === 'ARM');

/** Whether a state change, made by something other than the stop, undoes it. */
export const undone = (stop: Stop, state: State) =>
  stop === 'DISARM' ? ['ARMING', 'ARMED', 'ACTIVATING', 'ACTIVE'].includes(state) : ['ACTIVATING', 'ACTIVE'].includes(state);

/**
 * Step 13's lifecycle precondition for an operation that is not a stop, on the state counted from
 * acceptance. `already` is the "already in that state" answer, which applies first and only while
 * no other operation is outstanding.
 */
export function precondition(op: Operation, state: State, t: Traits, othersOutstanding: boolean): 'already' | 'met' | 'wrong-state' {
  const armable = canReportArmed(t);
  switch (op) {
    case 'ARM':
      if (state === 'ARMED' && !othersOutstanding) return 'already';
      return state === 'DISARMED' ? 'met' : 'wrong-state';
    case 'ACTIVATE':
      if (state === 'ACTIVE' && t.pattern === 'CONTINUOUS' && !othersOutstanding) return 'already';
      return state === (armable ? 'ARMED' : 'INACTIVE') ? 'met' : 'wrong-state';
    case 'RESET':
    case 'RUN_SELF_TEST': {
      if (state === 'UNKNOWN' && armable) return 'wrong-state';
      // A protective function that can report ARMED may still hold its arming while COMPLETED.
      const counted = state === 'COMPLETED' && armable && t.flags.has('PROTECTIVE') ? 'ARMED' : state;
      return ['ARMING', 'ARMED', 'ACTIVATING', 'ACTIVE', 'DEACTIVATING'].includes(counted) ? 'wrong-state' : 'met';
    }
    default:
      // A disarm or deactivate of a protective function is accepted in any state.
      // shortcut: its other step-13 limits (busy, constraint, ACTIVE inhibition) arrive with ticket 10.
      return 'met';
  }
}
