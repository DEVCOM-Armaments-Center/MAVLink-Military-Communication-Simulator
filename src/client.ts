// The Client's fixed protocol behaviour: discovery, and its belief about each function.
import { display, endpoint } from './codec.ts';
import type { Io, Party } from './engine.ts';
import { mavlink20 } from './mavlink.ts';
import type { ClientDecl } from './project.ts';
import { MANIFEST_SHA256 } from './release.ts';
import { RULES } from './rules.ts';

export interface ManagerBelief {
  manifest: 'supported' | 'unsupported' | 'unknown';
  catalogue?: string;
  /** Keyed by `payload_id/function_id`. */
  functions: Record<string, FunctionBelief>;
}
export interface FunctionBelief {
  instanceEpoch: string;
  payloadLabel: string;
  functionLabel: string;
  type: string;
  category: string;
  activationPattern: string;
  capabilityFlags: string;
}

export function client(decl: ClientDecl): Party {
  /** Keyed by the manager's `system/component`. */
  const belief: Record<string, ManagerBelief> = {};
  const SESSION = 7; // shortcut: one fixed session per run; restarts and multiple Clients (tickets 08, 11) need fresh ones
  let requestId = 0;
  const forMe = (m: any) => m.target_system === decl.systemId && m.target_component === decl.componentId;
  const request = (io: Io, to: any, messageId: number, params: number[] = []) => {
    const [param2 = 0, param3 = 0, param4 = 0, param5 = 0] = params;
    io.send('COMMAND_LONG', {
      target_system: to.srcSystem, target_component: to.srcComponent, command: mavlink20.MAV_CMD_REQUEST_MESSAGE,
      param1: messageId, param2, param3, param4, param5,
    }, RULES.discover);
  };

  return {
    id: decl.id, name: decl.name, role: 'Client', tx: endpoint(decl.systemId, decl.componentId),
    belief: () => belief,
    start() {},
    receive(m, io) {
      const from = m._header;
      const key = `${from.srcSystem}/${from.srcComponent}`;
      const known = belief[key];
      if (m._name === 'HEARTBEAT' && !known) {
        belief[key] = { manifest: 'unknown', functions: {} };
        request(io, from, mavlink20.MAVLINK_MSG_ID_COMPONENT_METADATA);
      }
      if (!known) return;
      const f = display(m);
      if (m._name === 'COMMAND_ACK' && forMe(m) && m.command === mavlink20.MAV_CMD_REQUEST_MESSAGE && m.result === mavlink20.MAV_RESULT_UNSUPPORTED) {
        // No general metadata: catalogue support is unknown, but the status still names the release.
        request(io, from, mavlink20.MAVLINK_MSG_ID_PAYLOAD_CATALOGUE_STATUS, [0, 0, ++requestId, SESSION]);
      } else if (m._name === 'PAYLOAD_CATALOGUE_STATUS' && (forMe(m) || m.target_system === 0)) {
        known.manifest = f.definition_manifest_sha256 === MANIFEST_SHA256 ? 'supported' : 'unsupported';
        known.catalogue = f.catalogue_state as string;
        const answersMe = m.requester_system_id === decl.systemId && m.requester_component_id === decl.componentId
          && m.session_id === SESSION && m.request_id === requestId;
        if (answersMe && known.manifest === 'supported') request(io, from, mavlink20.MAVLINK_MSG_ID_PAYLOAD_INFO);
      } else if (m._name === 'PAYLOAD_INFO' && known.manifest === 'supported') {
        known.functions[`${m.payload_id}/${m.function_id}`] = {
          instanceEpoch: f.instance_epoch as string, payloadLabel: f.payload_label as string, functionLabel: f.function_label as string,
          type: f.function_type as string, category: f.payload_category as string, activationPattern: f.activation_pattern as string,
          capabilityFlags: f.capability_flags as string,
        };
      }
    },
  };
}
