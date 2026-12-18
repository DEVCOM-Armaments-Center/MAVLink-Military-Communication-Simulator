// How a Client shows a function that advertises SELF_ACTIVATING or PROTECTIVE, from its
// PAYLOAD_STATE belief and the vehicle's landed state. XML PAYLOAD_CAPABILITY_FLAGS;
// GP #operations, #recovery-parachute-through-two-flights.
import { type Traits, canReportArmed } from './lifecycle.ts';

/**
 * `s` is the belief panel's view of the function's PAYLOAD_STATE (beliefs.ts); `landed` is the
 * MAV_LANDED_STATE entry name, or undefined while none is reported. Nothing is added for any other function.
 */
export function shownWith(s: { activationState?: string; selfActivation?: unknown; freshness: string }, t: Traits, landed?: string) {
  const selfActivating = t.flags.has('SELF_ACTIVATING');
  const protective = t.flags.has('PROTECTIVE');
  if (!selfActivating && !protective) return {};
  const current = s.freshness === 'current';
  // The lack of a current report counts as self_activation UNKNOWN, which is shown as able to activate.
  const self = current ? s.selfActivation : 'UNKNOWN';
  const state = current ? s.activationState! : 'UNKNOWN';
  const what = current ? state : 'no current report';

  const onGround = landed === 'MAV_LANDED_STATE_ON_GROUND';
  const unknown = !landed || landed === 'MAV_LANDED_STATE_UNDEFINED';
  const armable = canReportArmed(t);
  const able = self !== 'DISABLED';
  // Airborne: TAKEOFF, IN_AIR, LANDING, or unknown. Protecting: a current report in a state that protects.
  const protecting = !['DISARMED', 'INACTIVE', 'COMPLETED', 'UNKNOWN'].includes(state) || (!armable && state === 'INACTIVE' && self === 'ENABLED');
  // For the cautions, UNKNOWN and the lack of a current report count as the state it may activate from.
  const rest = armable ? 'ARMED' : 'INACTIVE';
  const counted = state === 'UNKNOWN' ? rest : state;
  // COMPLETED may still hold its arming, so on the ground it is a hazard to whoever handles the vehicle.
  const hazard = protective && onGround && (armable ? ['ARMED', 'COMPLETED'].includes(counted) : counted === rest && able);
  const mayFire = selfActivating && (onGround || unknown) && able && counted === rest;
  return {
    mayActivate: selfActivating && able,
    attention: protective && !onGround && !protecting ? `${what} ${unknown ? 'with the landed state unknown' : 'while airborne'}` : 'none',
    caution: hazard ? `${what} on the ground` : mayFire ? `can activate without a request ${onGround ? 'on the ground' : 'with the landed state unknown'}` : 'none',
  };
}
