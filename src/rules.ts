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

const RESOURCE_ID =
  'The simulator’s reading of a point the specification does not settle: without metadata nothing assigns resource_id. ' +
  'A Runtime-only Payload Manager here gives each function’s resource its function_id, a stable nonzero value.';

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
  resourceQuery: { text: 'An accepted query is answered with one PAYLOAD_RESOURCE for every matching current resource.', href: `${GP}#querying-and-streaming-reports`, reading: RESOURCE_ID },
  resourceChange: { text: 'One unit is one future activation. A unit leaves the count once it cannot be used again, however the operation ended, and only a new replenishment_epoch replenishes the resource.', href: `${GP}#operations`, reading: RESOURCE_ID },
  protective: { text: 'A disarm or deactivate of a protective function removes a protection, so it is not a stop: it gets none of a stop’s exceptions, is refused at step 13 only while the function is busy, a constraint excludes it or an ACTIVE inhibition prevents it, and one of a spent function completes only from the device’s answer.', href: `${GP}#lifecycle-preconditions` },
  preempted: { text: 'An operation that a stop, or another change of the function’s state, ends reports CANCELLED with PREEMPTED and names the cause.', href: `${GP}#stops` },
} satisfies Record<string, Rule>;
