// The Payload Manager's fixed protocol behaviour. A Project only declares what it presents;
// every manager here is a Runtime-only Payload Manager.
import { endpoint, enumValue } from './codec.ts';
import type { Io, Party } from './engine.ts';
import { mavlink20 } from './mavlink.ts';
import type { PayloadManagerDecl } from './project.ts';
import { MANIFEST_SHA256 } from './release.ts';
import { type Rule, RULES } from './rules.ts';

const STARTUP_MS = 50; // the device's own boot time before its first frame
const UNKNOWN_COUNT = 0xffff;

export function payloadManager(decl: PayloadManagerDecl): Party {
  const managerEpoch = 1n; // first power-on; a restart (ticket 08) takes a new one
  let reportSequence = 0;
  // Microseconds since power-on, the monotonic clock its reports are stamped with.
  const clock = (io: Io) => ({ observation_time_usec: BigInt(io.now) * 1000n, time_basis: mavlink20.PAYLOAD_TIME_BASIS_INSTANCE_MONOTONIC });

  const heartbeat = (io: Io) => {
    io.send('HEARTBEAT', {
      // GP gives no HEARTBEAT type for a Payload Manager; the simulator uses ONBOARD_CONTROLLER.
      type: mavlink20.MAV_TYPE_ONBOARD_CONTROLLER, autopilot: mavlink20.MAV_AUTOPILOT_INVALID,
      system_status: mavlink20.MAV_STATE_ACTIVE,
    }, RULES.heartbeat);
    io.after(1000, () => heartbeat(io));
  };

  /** Unsolicited when `answer` is absent: then broadcast with zero correlation fields. */
  const catalogueStatus = (io: Io, rule: Rule, answer: Record<string, number> = {}) =>
    io.send('PAYLOAD_CATALOGUE_STATUS', {
      ...clock(io), manager_epoch: managerEpoch, report_sequence: ++reportSequence,
      catalogue_state: mavlink20.PAYLOAD_CATALOGUE_STATE_UNAVAILABLE, definition_manifest_sha256: hexBytes(MANIFEST_SHA256),
      catalogue_revision: 0, catalogue_file_crc: 0, payload_count: UNKNOWN_COUNT, function_count: UNKNOWN_COUNT,
      original_system_id: decl.systemId, original_component_id: decl.componentId, ...answer,
    }, rule);

  const functions = decl.payloads.flatMap((p) => p.functions.map((f) => ({ p, f })));
  const instanceEpoch = 1n; // first instance of every payload; a hot-swap (ticket 08) takes a new one
  const payloadInfo = (io: Io, { p, f }: (typeof functions)[number], rule: Rule) =>
    io.send('PAYLOAD_INFO', {
      ...clock(io), instance_epoch: instanceEpoch, descriptor_revision: 1,
      capability_flags: f.capabilityFlags.reduce((bits, flag) => bits | enumValue(flag), 0),
      payload_id: p.payloadId, function_id: f.functionId, function_type: enumValue(f.type),
      original_system_id: decl.systemId, original_component_id: decl.componentId,
      payload_category: enumValue(p.category), activation_pattern: enumValue(f.activationPattern),
      payload_label: p.label, function_label: f.label,
    }, rule);

  return {
    id: decl.id, name: decl.name, role: 'Payload Manager', tx: endpoint(decl.systemId, decl.componentId),
    start: (io) => io.after(STARTUP_MS, () => {
      heartbeat(io);
      catalogueStatus(io, RULES.announce);
      for (const fn of functions) payloadInfo(io, fn, RULES.announce);
    }),
    receive(m, io) {
      if (m._name !== 'COMMAND_LONG' || m.target_system !== decl.systemId || m.target_component !== decl.componentId) return;
      const { srcSystem, srcComponent } = m._header;
      const ack = (result: number, rule: Rule) =>
        io.send('COMMAND_ACK', { command: m.command, result, target_system: srcSystem, target_component: srcComponent }, rule);
      if (m.command === mavlink20.MAV_CMD_REQUEST_MESSAGE && m.param1 === mavlink20.MAVLINK_MSG_ID_PAYLOAD_CATALOGUE_STATUS) {
        ack(mavlink20.MAV_RESULT_ACCEPTED, RULES.accepted);
        catalogueStatus(io, RULES.catalogueStatus, {
          request_id: m.param4, session_id: m.param5, requester_system_id: srcSystem, requester_component_id: srcComponent,
          target_system: srcSystem, target_component: srcComponent,
        });
      } else if (m.command === mavlink20.MAV_CMD_REQUEST_MESSAGE && m.param1 === mavlink20.MAVLINK_MSG_ID_PAYLOAD_INFO) {
        // shortcut: selectors are not yet checked for DENIED or FAILED; ticket 07 brings the full Command Results table.
        const matches = functions.filter(({ p, f }) => (!m.param2 || m.param2 === p.payloadId) && (!m.param3 || m.param3 === f.functionId));
        ack(mavlink20.MAV_RESULT_ACCEPTED, RULES.accepted);
        for (const fn of matches) payloadInfo(io, fn, RULES.payloadInfo);
      } else {
        ack(mavlink20.MAV_RESULT_UNSUPPORTED, RULES.unsupported);
      }
    },
  };
}

const hexBytes = (hex: string) => hex.match(/../g)!.map((b) => parseInt(b, 16));
