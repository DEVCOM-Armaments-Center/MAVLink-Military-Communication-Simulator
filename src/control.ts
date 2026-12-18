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

/** The vehicle's system manager, such as its autopilot: it publishes the controlling GCS of the whole system. */
export function systemManager(decl: OperatorControlDecl): Party {
  const s = decl.systemManager;
  const control: Control = { main: decl.gcsMain, secondary: decl.gcsSecondary ?? [], takeover: decl.takeoverAllowed ?? true };
  return {
    id: s.id, name: s.name, role: 'System Manager', tx: endpoint(s.systemId, s.componentId),
    // It sends no HEARTBEAT, so the Clients do not try to discover payloads on it.
    start(io) {
      const stream = () => {
        io.send('CONTROL_STATUS', statusFields(control, true), RULES.systemControl);
        io.after(CONTROL_STATUS_MS, stream);
      };
      io.after(STARTUP_MS, stream);
    },
    receive() {},
  };
}
