// The rule behind each simulated behaviour, linked to the published documentation.
/** The published documentation every rule links to. shortcut: the unversioned /en/ pages, as no MAVLink-M release is published; point DOCS at the release's own pages once one is. */
export const DOCS = 'https://mavlink-m.dronecode.org/en';
export const GP = `${DOCS}/services/generic_payload.html`;
export const PM = `${DOCS}/services/payload_metadata.html`;
export const MESSAGES = `${DOCS}/messages/military.html`;

export interface Rule {
  text: string;
  href: string;
  /** Set where the simulator reads a point the specification does not settle. */
  reading?: string;
}

/** Shown wherever the definition manifest digest is sent. */
export const DIGEST =
  'The definition_manifest_sha256 sent here is the simulator’s stand-in: the SHA-256 of the rehearsal build’s manifest file ' +
  '(an archive listing, version 0.0.0), not the digest of a published definition manifest. A real Payload Manager sends its release’s.';

const RUNTIME_ONLY =
  'The simulator’s reading of a point the specification does not settle: the dialect has no catalogue state for a ' +
  'Payload Manager that never publishes a catalogue. A Runtime-only Payload Manager here answers COMPONENT_METADATA ' +
  'with UNSUPPORTED and sends PAYLOAD_CATALOGUE_STATUS with state UNAVAILABLE, its real definition manifest digest, ' +
  'zero catalogue revision and CRC, and unknown payload and function counts. ' + DIGEST;

const RESOURCE_ID =
  'The simulator’s reading of a point the specification does not settle: without metadata nothing assigns resource_id. ' +
  'A Runtime-only Payload Manager here gives each function’s resource its function_id, a stable nonzero value.';

const CLOCK_NUMBERS =
  'The specification gives examples here, not values. The simulator’s own numbers: a Client repeats the exchange every 10 s, ' +
  'holds an estimate for 60 s, and allows 100 ppm of drift between the two clocks; a Payload Manager tolerates 1 s of clock error.';

export const RULES = {
  heartbeat: { text: 'HEARTBEAT describes the Payload Manager component, not the functions behind it.', href: `${GP}#payload-manager-payloads-and-functions` },
  announce: { text: 'The Payload Manager sends PAYLOAD_CATALOGUE_STATUS and each function’s PAYLOAD_INFO after startup and whenever they change.', href: `${GP}#discovery`, reading: RUNTIME_ONLY },
  discover: { text: 'A Client requests COMPONENT_METADATA from each component, then PAYLOAD_CATALOGUE_STATUS and PAYLOAD_INFO for all functions.', href: `${GP}#discovery` },
  stopOnly: {
    text: 'A Client that does not support the Payload Manager’s definition manifest interprets no payload values and sends no payload requests, but may send a generic DISARM or DEACTIVATE that the PAYLOAD_INFO of a function without PROTECTIVE advertises.',
    href: `${PM}#versions`,
    reading: 'The simulator’s reading of a point the specification does not settle: whether such a Client may still query PAYLOAD_INFO or PAYLOAD_STATE with MAV_CMD_REQUEST_MESSAGE. Here it sends no queries, and learns of functions and their activation state from the Payload Manager’s announcements and the reports it sends on a change or for another Client.',
  },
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
  device: { text: 'The device interface behind the Payload Manager is not defined by the protocol; the simulator shows the commands it passes and the answers and changes it receives.', href: `${GP}#payload-manager-payloads-and-functions` },
  lostReplies: { text: 'A sent request proves only that it was sent; reports can be lost, and the safe way to recover a lost outcome is to resend the identical request under the same key.', href: `${GP}#lost-replies-and-one-way-links` },
  resend: { text: 'A Client recovers a lost status by resending the identical request under the same key; it never takes a new request_id for an outcome it does not know.', href: `${GP}#lost-replies-and-one-way-links` },
  instanceChanges: { text: 'A replaced payload takes a greater instance_epoch; a restarted Payload Manager takes a new manager_epoch and new instance epochs, and holds no records.', href: `${GP}#instance-changes` },
  restart: { text: 'After a restart the Payload Manager takes a new manager_epoch, restarts report_sequence, and announces PAYLOAD_CATALOGUE_STATUS and every function’s PAYLOAD_INFO; the instance epochs change, so each function’s PAYLOAD_STATE is reported again.', href: `${PM}#runtime-changes`, reading: DIGEST },
  redescribed: { text: 'A function that moves to a new descriptor announces PAYLOAD_INFO with a greater descriptor_revision. A request already accepted runs on to its real outcome; a new request that names the old descriptor is rejected PROFILE_MISMATCH at step 10, a generic stop excepted.', href: `${GP}#descriptor-change-during-a-request` },
  demate: {
    text: 'The Payload Manager is on the payload side of the Connector, so pulling the payload off takes the manager and its link with it: its HEARTBEAT and reports stop, and nothing reaches it. Mated again, it powers on with a new manager_epoch and new instance epochs, holds no records or rules, and announces itself. A Client keeps the last report of an armed or active function in view, marked as not current, until a newer report replaces it.',
    href: `${GP}#report-renewal-and-display`,
  },
  replaced: { text: 'A request the replaced instance accepted, or that had passed steps 1 to 12, ends FAILED with STALE_INSTANCE and is never carried out on the replacement, which is announced with a greater instance_epoch.', href: `${GP}#instance-changes` },
  reinstall: { text: 'A restart may discard stream rules: a Client that detects one through manager_epoch reinstalls the rules it needs.', href: `${GP}#querying-and-streaming-reports` },
  probe: { text: 'A Client that sees a new instance_epoch it cannot show as current probes with operation NONE, which step 6 rejects without effect, so that the status names the current epoch.', href: `${GP}#instance-changes` },
  timesyncProbe: {
    text: 'A Client that ages reports or stamps requests on the INSTANCE_MONOTONIC basis keeps an estimate of the reporting component’s clock from repeated TIMESYNC exchanges, each probe addressed to that component.',
    href: `${GP}#clock-estimates`, reading: CLOCK_NUMBERS,
  },
  timesyncAnswer: { text: 'The Payload Manager answers TIMESYNC from the clock on which it evaluates INSTANCE_MONOTONIC requests and cancels, whatever basis its own reports use.', href: `${GP}#clock-estimates` },
  expired: {
    text: 'A request is EXPIRED when request_time_usec is 0, its basis is UNKNOWN, valid_for_msec is 0 or above 60000, it has expired, it is stamped later than the Payload Manager’s time by more than its tolerance, or its age cannot be evaluated. A stop is rejected only when its lifetime has demonstrably ended.',
    href: `${GP}#processing-order`, reading: CLOCK_NUMBERS,
  },
  profileRequest: { text: 'A Client builds a profile operation only from a capability profile it has verified, naming the action or property, its payload-operation binding and the profile version, with typed input as RFC 8785 canonical JSON of at most 64 bytes.', href: `${GP}#operations` },
  cancel: { text: 'A Client asks to stop an outstanding operation with PAYLOAD_OPERATION_CANCEL, each cancel stamped anew, and waits the declared cancelResponseMsec plus the round trip before treating the outcome as unknown.', href: `${GP}#cancellation` },
  stopWithoutBasis: { text: 'A requester with neither a current TIMESYNC estimate of the Payload Manager’s clock nor trusted UTC stamps a stop on the UNKNOWN basis with request_time_usec 0. Its age cannot be evaluated, so it is not rejected for it.', href: `${GP}#stops` },
  requestWithoutBasis: {
    text: 'Only a stop may carry the UNKNOWN basis with request_time_usec 0; any other request is rejected EXPIRED.', href: `${GP}#processing-order`,
    reading: 'The simulator’s reading: the specification lets a Client without a usable time basis stamp only a stop, and shows no other request from it. The simulated Client sends the operator’s request anyway, on the UNKNOWN basis, so that the rejection can be seen.',
  },
  landedState: {
    text: 'The autopilot reports the vehicle’s landed state in EXTENDED_SYS_STATE. A Client shows a protective function from it: needing attention while airborne or while the landed state is unknown, unless a current report shows it protecting, and as a caution on the ground while it is armed or COMPLETED.',
    href: `${GP}#recovery-parachute-through-two-flights`,
    reading: 'The simulator’s choice: the autopilot sends EXTENDED_SYS_STATE once a second and at once on each change.',
  },
  systemControl: { text: 'The vehicle’s system manager publishes its controlling GCS in CONTROL_STATUS with GCS_CONTROL_STATUS_FLAGS_SYSTEM_MANAGER. A Payload Manager applies operator control once it arrives, and keeps the latest one until a newer one replaces it.', href: `${GP}#operator-control` },
  notInControl: { text: 'At step 5, a request from another system that the operator control protocol does not let control the Payload Manager is rejected NOT_IN_CONTROL. Components of its own system, stops, cancels and property reads are never rejected for control.', href: `${GP}#operator-control` },
  requestControl: {
    text: 'A Client that gets NOT_IN_CONTROL shows it to its operator and never requests control by itself. Only on the operator’s choice does it send MAV_CMD_REQUEST_OPERATOR_CONTROL, to the Payload Manager rather than to the system manager, which would hand over the whole vehicle.',
    href: `${GP}#operator-control`,
    reading: 'The simulator’s choice of parameters: param2 1 (allow later takeover), param3 10 s, param4 the Client’s own system ID.',
  },
  controlGranted: {
    text: 'A Payload Manager that supports control of its own component grants a request for it when takeover is allowed or nobody holds control, acknowledges it, and publishes CONTROL_STATUS for its own controlling GCS, without the system manager flag, on each change and at about 1 Hz while that GCS holds control. Otherwise it uses the system manager’s.',
    href: `${GP}#operator-control`,
    reading: 'The simulator’s choice of parameters: param2 1 (allow later takeover) unless the operator chooses otherwise, param3 10 s, param4 the Client’s own system ID; a single GCS, not a range.',
  },
  takeoverRefused: {
    text: 'When takeover needs permission, the request for control is answered FAILED, and the same command goes to the GCS in control to tell it of the request. That GCS acknowledges it, and its operator may release control or request it again with takeover allowed.',
    href: 'https://mavlink.io/en/messages/development.html#MAV_CMD_REQUEST_OPERATOR_CONTROL',
    reading: 'The simulator’s reading: the notice goes to the gcs_main system, component 0, since the Payload Manager does not know the GCS component. The 10 s limit after the owner allows takeover is not simulated.',
  },
  ownControlUnsupported: { text: 'A Payload Manager need not support control of its own component. One that does not answers MAV_CMD_REQUEST_OPERATOR_CONTROL UNSUPPORTED and applies the system manager’s control only; a GCS then asks the system manager, which hands over the whole vehicle.', href: `${GP}#operator-control` },
  denied: {
    text: 'At step 5, a request from a requester the Payload Manager does not authorise is rejected DENIED, a stop too; a cancel from one is answered DENIED with the target’s current stage.',
    href: `${GP}#processing-order`,
    reading: 'The simulator’s reading: authorisation is a list of requester system IDs, set per Payload Manager; components of its own system are always authorised. The protocol leaves the policy to the application, and real authentication needs MAVLink 2 signing, which the simulator does not cover.',
  },
  routing: { text: 'A router forwards a message that names a target on the link where it has heard that component, and a message that names none on every other link. It forwards the frame unchanged, so the packet source stays the sender.', href: 'https://mavlink.io/en/guide/routing.html' },
  routerBroadcast: { text: 'A router that cannot decode this dialect cannot read a PAYLOAD_* message’s target, so it forwards the message on every link. Every Payload Manager behind it ignores a request not addressed to it, and every Client receives every report and status.', href: `${GP}#several-payload-managers-and-several-payloads` },
  routerDrop: {
    text: 'This Router drops a frame whose message ID it cannot decode. HEARTBEAT and the other upstream messages still pass, so a command can be acknowledged while the report it asks for never arrives.',
    href: `${GP}#several-payload-managers-and-several-payloads`,
    reading: 'Not a rule of the specification, which has a router that cannot decode this dialect forward on every link. Dropping is what the source of ArduPilot Copter 4.7.3 (default link options) and PX4 v1.18.0 shows: read, not tested in SITL. See the Router presets on the About page.',
  },
} satisfies Record<string, Rule>;
