// The rule behind each simulated behaviour, linked to the published documentation.
const GP = 'https://mavlink-m.dronecode.org/en/services/generic_payload.html';
const PM = 'https://mavlink-m.dronecode.org/en/services/payload_metadata.html';

export interface Rule {
  text: string;
  href: string;
  /** Set where the simulator reads a point the specification does not settle. */
  reading?: string;
}

const RUNTIME_ONLY =
  'The simulator’s reading of a point the specification does not settle: the dialect has no catalogue state for a ' +
  'Payload Manager that never publishes a catalogue. A Runtime-only Payload Manager here answers COMPONENT_METADATA ' +
  'with UNSUPPORTED and sends PAYLOAD_CATALOGUE_STATUS with state UNAVAILABLE, its real definition manifest digest, ' +
  'zero catalogue revision and CRC, and unknown payload and function counts.';

export const RULES = {
  heartbeat: { text: 'HEARTBEAT describes the Payload Manager component, not the functions behind it.', href: `${GP}#payload-manager-payloads-and-functions` },
  announce: { text: 'The Payload Manager sends PAYLOAD_CATALOGUE_STATUS and each function’s PAYLOAD_INFO after startup and whenever they change.', href: `${GP}#discovery`, reading: RUNTIME_ONLY },
  discover: { text: 'A Client requests COMPONENT_METADATA from each component, then PAYLOAD_CATALOGUE_STATUS and PAYLOAD_INFO for all functions.', href: `${GP}#discovery` },
  unsupported: { text: 'A command, message, or command mode that is not supported is answered UNSUPPORTED.', href: `${GP}#command-results`, reading: RUNTIME_ONLY },
  accepted: { text: 'A valid command that was carried out is answered ACCEPTED; one COMMAND_ACK for each command.', href: `${GP}#command-results` },
  catalogueStatus: { text: 'A solicited PAYLOAD_CATALOGUE_STATUS is answered within 1000 ms, addressed to the requester.', href: `${PM}#publishing-the-catalogue`, reading: RUNTIME_ONLY },
  payloadInfo: { text: 'An accepted query is answered with one PAYLOAD_INFO for every matching current function.', href: `${GP}#querying-and-streaming-reports` },
  stateQuery: { text: 'An accepted query is answered with one PAYLOAD_STATE for every matching function for which state is available.', href: `${GP}#querying-and-streaming-reports` },
  stateChange: { text: 'PAYLOAD_STATE reports each lifecycle change with its change source and, for a request, its requester.', href: `${GP}#operations` },
  renewal: { text: 'While a function is armed, active or changing, is protective and not protecting, or may activate by itself, its PAYLOAD_STATE is renewed at intervals of at most half its validity, and for three validity periods after it leaves that condition.', href: `${GP}#report-renewal-and-display` },
  operatorCommand: { text: 'A Client queries reports with MAV_CMD_REQUEST_MESSAGE and sets stream rules with MAV_CMD_SET_MESSAGE_INTERVAL, selecting by payload, function and record, with 0 as the wildcard.', href: `${GP}#querying-and-streaming-reports` },
  request: { text: 'A Client requests a generic operation with PAYLOAD_OPERATION_REQUEST, naming the instance and descriptor it read from PAYLOAD_INFO.', href: `${GP}#operations` },
  operation: { text: 'A status reports how far processing has got; the function’s physical state is observed separately in PAYLOAD_STATE.', href: `${GP}#operations` },
  processingOrder: { text: 'The Payload Manager checks a request in a fixed order and answers REJECTED at the first check that fails.', href: `${GP}#processing-order` },
  repeat: { text: 'A repeat under a recorded key is never executed again: it is answered from the record.', href: `${GP}#repeated-requests-and-records` },
  lifecycle: { text: 'Each generic operation is accepted only in the states its lifecycle precondition lists; one already in the state it leads to completes with SUCCESS.', href: `${GP}#lifecycle-preconditions` },
  stop: { text: 'A stop is never refused because of the function’s condition, is always attempted on the device, and completes once the function is in the state it asks for.', href: `${GP}#stops` },
  protective: { text: 'A disarm or deactivate of a protective function removes a protection, so it is not a stop: it gets none of a stop’s exceptions, is refused at step 13 only while the function is busy, a constraint excludes it or an ACTIVE inhibition prevents it, and one of a spent function completes only from the device’s answer.', href: `${GP}#lifecycle-preconditions` },
  preempted: { text: 'An operation that a stop, or another change of the function’s state, ends reports CANCELLED with PREEMPTED and names the cause.', href: `${GP}#stops` },
  device: { text: 'The device interface behind the Payload Manager is not defined by the protocol; the simulator shows the commands it passes and the answers and changes it receives.', href: `${GP}#payload-manager-payloads-and-functions` },
  lostReplies: { text: 'A sent request proves only that it was sent; reports can be lost, and the safe way to recover a lost outcome is to resend the identical request under the same key.', href: `${GP}#lost-replies-and-one-way-links` },
  resend: { text: 'A Client recovers a lost status by resending the identical request under the same key; it never takes a new request_id for an outcome it does not know.', href: `${GP}#lost-replies-and-one-way-links` },
  instanceChanges: { text: 'A replaced payload takes a greater instance_epoch; a restarted Payload Manager takes a new manager_epoch and new instance epochs, and holds no records.', href: `${GP}#instance-changes` },
  restart: { text: 'After a restart the Payload Manager takes a new manager_epoch, restarts report_sequence, and announces PAYLOAD_CATALOGUE_STATUS and every function’s PAYLOAD_INFO; the instance epochs change, so each function’s PAYLOAD_STATE is reported again.', href: `${PM}#runtime-changes` },
  replaced: { text: 'A request the replaced instance accepted, or that had passed steps 1 to 12, ends FAILED with STALE_INSTANCE and is never carried out on the replacement, which is announced with a greater instance_epoch.', href: `${GP}#instance-changes` },
  reinstall: { text: 'A restart may discard stream rules: a Client that detects one through manager_epoch reinstalls the rules it needs.', href: `${GP}#querying-and-streaming-reports` },
  probe: { text: 'A Client that sees a new instance_epoch it cannot show as current probes with operation NONE, which step 6 rejects without effect, so that the status names the current epoch.', href: `${GP}#instance-changes` },
} satisfies Record<string, Rule>;
