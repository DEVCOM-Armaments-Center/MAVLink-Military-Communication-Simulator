// Operator control (GP #operator-control), with CONTROL_STATUS and MAV_CMD_REQUEST_OPERATOR_CONTROL
// from the development.xml revision the release manifest pins. The vehicle's system manager is its own
// party; the Payload Manager applies the control it publishes at step 5 (processing.ts).
import { endpoint, values } from './codec.ts';
import type { Party } from './engine.ts';
import { mavlink20 } from './mavlink.ts';
import type { OperatorControlDecl } from './project.ts';
import { RULES } from './rules.ts';

/** Who controls a component: `main` 0 means no GCS is. `secondary` is set only in multi-owner mode. */
export interface Control { main: number; secondary: number[]; takeover: boolean }

const STARTUP_MS = 50;
/** CONTROL_STATUS is broadcast "at low rate (nominally 1 Hz)" (development.xml). */
export const CONTROL_STATUS_MS = 1000;

/** CONTROL_STATUS fields for `c`; `systemManager` sets the flag that makes it the whole system's. */
export const statusFields = (c: Control, systemManager: boolean) => ({
  flags: (systemManager ? mavlink20.GCS_CONTROL_STATUS_FLAGS_SYSTEM_MANAGER : 0) | (c.takeover ? mavlink20.GCS_CONTROL_STATUS_FLAGS_TAKEOVER_ALLOWED : 0),
  gcs_main: c.main,
  gcs_secondary: String.fromCharCode(...Array.from({ length: 10 }, (_, i) => c.secondary[i] ?? 0)), // uint8_t[10], packed as bytes
});

/** A received CONTROL_STATUS: whether it is a system manager's, and the control it publishes. */
export function readStatus(m: any): { systemManager: boolean; control: Control } {
  const { flags, gcs_main, gcs_secondary } = values(m) as { flags: number; gcs_main: number; gcs_secondary: string };
  return {
    systemManager: !!(flags & mavlink20.GCS_CONTROL_STATUS_FLAGS_SYSTEM_MANAGER),
    control: { main: gcs_main, secondary: Array.from(gcs_secondary, (ch) => ch.charCodeAt(0)).filter(Boolean), takeover: !!(flags & mavlink20.GCS_CONTROL_STATUS_FLAGS_TAKEOVER_ALLOWED) },
  };
}

/** The autopilot that reports the landed state when the vehicle has no operator control: a component of the vehicle's system. */
export const AUTOPILOT = { id: 'autopilot', name: 'Autopilot', componentId: 1 };
/** EXTENDED_SYS_STATE period: the simulator's choice; it is also sent at once on each change. */
export const LANDED_STATE_MS = 1000;

/**
 * The vehicle's autopilot: its system manager when `decl` is set, which publishes the controlling GCS of the whole system,
 * and, when `landed` is set, the source of the vehicle's landed state in EXTENDED_SYS_STATE.
 * `landed.at` gives the MAV_LANDED_STATE entry name at a time; `changesMs` are the times it changes.
 */
export function systemManager(decl: OperatorControlDecl | undefined, systemId: number, landed?: { at(ms: number): string | undefined; changesMs: number[] }): Party {
  const s = decl?.systemManager ?? { ...AUTOPILOT, systemId };
  const control: Control | undefined = decl && { main: decl.gcsMain, secondary: decl.gcsSecondary ?? [], takeover: decl.takeoverAllowed ?? true };
  return {
    id: s.id, name: s.name, role: 'System Manager', tx: endpoint(s.systemId, s.componentId),
    // It sends no HEARTBEAT, so the Clients do not try to discover payloads on it.
    start(io) {
      const every = (ms: number, send: () => void) => {
        const loop = () => { send(); io.after(ms, loop, 'renewal'); };
        io.after(STARTUP_MS, loop);
      };
      if (control) every(CONTROL_STATUS_MS, () => io.send('CONTROL_STATUS', statusFields(control, true), RULES.systemControl));
      if (!landed) return;
      const report = () => {
        const state = landed.at(io.now);
        if (state) io.send('EXTENDED_SYS_STATE', { vtol_state: mavlink20.MAV_VTOL_STATE_UNDEFINED, landed_state: mavlink20[state] }, RULES.landedState);
      };
      every(LANDED_STATE_MS, report);
      for (const t of landed.changesMs) if (t >= STARTUP_MS) io.after(t, report, 'state change');
    },
    receive() {},
  };
}
