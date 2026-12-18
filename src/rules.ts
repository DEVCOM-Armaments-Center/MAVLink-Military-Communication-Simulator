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
  'The simulator sends a substitute value in definition_manifest_sha256. This value is the SHA-256 of the manifest file of the rehearsal build ' +
  '(an archive list, version 0.0.0). It is not the digest of a published definition manifest. A real Payload Manager sends the digest of its release.';

const RUNTIME_ONLY =
  'Simulator interpretation: the specification does not give a rule for this condition. The dialect has no catalogue state for a Payload Manager that never publishes a catalogue. ' +
  'In the simulator, a Runtime-only Payload Manager answers COMPONENT_METADATA with UNSUPPORTED. It sends PAYLOAD_CATALOGUE_STATUS with state UNAVAILABLE, ' +
  'the digest of its real definition manifest, catalogue revision 0, CRC 0, and unknown payload and function counts. ' + DIGEST;

const RESOURCE_ID =
  'Simulator interpretation: the specification does not give a rule for this condition. Without metadata, nothing assigns resource_id. ' +
  'In the simulator, a Runtime-only Payload Manager sets the resource_id of each function to its function_id, a stable value that is not zero.';

const CLOCK_NUMBERS =
  'The specification gives examples here, not values. The simulator uses these values: a Client repeats the exchange every 10 s, ' +
  'keeps an estimate for 60 s, and accepts 100 ppm of drift between the two clocks. A Payload Manager accepts 1 s of clock error.';

export const RULES = {
  heartbeat: { text: 'HEARTBEAT describes the Payload Manager component, not the functions behind it.', href: `${GP}#payload-manager-payloads-and-functions` },
  announce: { text: 'The Payload Manager sends PAYLOAD_CATALOGUE_STATUS and the PAYLOAD_INFO of each function after startup and when they change.', href: `${GP}#discovery`, reading: RUNTIME_ONLY },
  discover: { text: 'A Client requests COMPONENT_METADATA from each component, then PAYLOAD_CATALOGUE_STATUS and PAYLOAD_INFO for all functions.', href: `${GP}#discovery` },
  stopOnly: {
    text: 'A Client that does not support the definition manifest of the Payload Manager does not interpret payload values. It does not send payload requests. It can send a generic DISARM or DEACTIVATE if the PAYLOAD_INFO of a function without PROTECTIVE advertises it.',
    href: `${PM}#versions`,
    reading: 'Simulator interpretation: the specification does not tell if such a Client can still query PAYLOAD_INFO or PAYLOAD_STATE with MAV_CMD_REQUEST_MESSAGE. In the simulator, the Client sends no queries. It finds the functions and their activation state from the announcements of the Payload Manager. It also uses the reports that the Payload Manager sends on a change or for another Client.',
  },
  unsupported: { text: 'The Payload Manager answers UNSUPPORTED to a command, message or command mode that it does not support.', href: `${GP}#command-results`, reading: RUNTIME_ONLY },
  accepted: { text: 'The Payload Manager answers ACCEPTED to a valid command that it did. It sends one COMMAND_ACK for each command.', href: `${GP}#command-results` },
  catalogueStatus: { text: 'The Payload Manager sends a solicited PAYLOAD_CATALOGUE_STATUS within 1000 ms, addressed to the requester.', href: `${PM}#publishing-the-catalogue`, reading: RUNTIME_ONLY },
  payloadInfo: { text: 'The Payload Manager answers an accepted query with one PAYLOAD_INFO for each current function that matches.', href: `${GP}#querying-and-streaming-reports` },
  stateQuery: { text: 'The Payload Manager answers an accepted query with one PAYLOAD_STATE for each matching function that has an available state.', href: `${GP}#querying-and-streaming-reports` },
  stateChange: { text: 'PAYLOAD_STATE reports each lifecycle change with its change source. For a request, it also reports the requester.', href: `${GP}#operations` },
  renewal: { text: 'The Payload Manager renews the PAYLOAD_STATE of a function at intervals of not more than half of its validity. It does this while the function is armed, active or in transition, is protective and does not protect, or can activate without a request. It continues for three validity periods after this condition stops.', href: `${GP}#report-renewal-and-display` },
  operatorCommand: { text: 'A Client queries reports with MAV_CMD_REQUEST_MESSAGE and sets stream rules with MAV_CMD_SET_MESSAGE_INTERVAL. It selects by payload, function and record, with 0 as the wildcard.', href: `${GP}#querying-and-streaming-reports` },
  request: { text: 'A Client requests a generic operation with PAYLOAD_OPERATION_REQUEST. The request names the instance and descriptor that the Client read from PAYLOAD_INFO.', href: `${GP}#operations` },
  operation: { text: 'A status reports the progress of the processing. PAYLOAD_STATE reports the physical state of the function separately.', href: `${GP}#operations` },
  processingOrder: { text: 'The Payload Manager checks a request in a fixed order. It answers REJECTED at the first check that fails.', href: `${GP}#processing-order` },
  repeat: { text: 'The Payload Manager never executes a repeat under a recorded key again. It answers the repeat from the record.', href: `${GP}#repeated-requests-and-records` },
  lifecycle: { text: 'The Payload Manager accepts a generic operation only in the states that its lifecycle precondition lists. If the function is already in the result state of the operation, the operation completes with SUCCESS.', href: `${GP}#lifecycle-preconditions` },
  stop: { text: 'The Payload Manager never rejects a stop because of the condition of the function. It always tries the stop on the device. The stop completes when the function is in the requested state.', href: `${GP}#stops` },
  resourceQuery: { text: 'The Payload Manager answers an accepted query with one PAYLOAD_RESOURCE for each current resource that matches.', href: `${GP}#querying-and-streaming-reports`, reading: RESOURCE_ID },
  resourceChange: { text: 'One unit is one future activation. A unit leaves the count when the function cannot use it again, independently of how the operation ended. Only a new replenishment_epoch replenishes the resource.', href: `${GP}#operations`, reading: RESOURCE_ID },
  protective: { text: 'A disarm or deactivate of a protective function removes a protection. For this reason, it is not a stop, and the exceptions for a stop do not apply to it. Step 13 rejects it only if the function is busy, a constraint excludes it, or an ACTIVE inhibition prevents it. For a spent function, it completes only from the answer of the device.', href: `${GP}#lifecycle-preconditions` },
  preempted: { text: 'When a stop or another change of the function state ends an operation, the operation reports CANCELLED with PREEMPTED. The status names the cause.', href: `${GP}#stops` },
  device: { text: 'The protocol does not define the device interface behind the Payload Manager. The simulator shows the commands that the interface passes, and the answers and changes that it receives.', href: `${GP}#payload-manager-payloads-and-functions` },
  lostReplies: { text: 'A sent request shows only that the Client sent it. Reports can be lost. To find a lost outcome safely, resend the identical request with the same key.', href: `${GP}#lost-replies-and-one-way-links` },
  resend: { text: 'To find a lost status, a Client resends the identical request with the same key. It never uses a new request_id for an outcome that it does not know.', href: `${GP}#lost-replies-and-one-way-links` },
  instanceChanges: { text: 'A replaced payload uses a greater instance_epoch. A restarted Payload Manager uses a new manager_epoch and new instance epochs, and keeps no records.', href: `${GP}#instance-changes` },
  restart: { text: 'After a restart, the Payload Manager uses a new manager_epoch and restarts report_sequence. It announces PAYLOAD_CATALOGUE_STATUS and the PAYLOAD_INFO of each function. Because the instance epochs change, it reports the PAYLOAD_STATE of each function again.', href: `${PM}#runtime-changes`, reading: DIGEST },
  redescribed: { text: 'When a function moves to a new descriptor, the Payload Manager announces PAYLOAD_INFO with a greater descriptor_revision. A request that it accepted before continues to its real outcome. Step 10 rejects a new request that names the old descriptor with PROFILE_MISMATCH, but not a generic stop.', href: `${GP}#descriptor-change-during-a-request` },
  demate: {
    text: 'The Payload Manager is on the payload side of the Connector. A demate removes the Payload Manager and its link together with the payload. Its HEARTBEAT and reports stop, and no message reaches it. After a mate, it powers on with a new manager_epoch and new instance epochs. It keeps no records or rules, and it announces itself. A Client continues to show the last report of an armed or active function, marked as not current, until a newer report replaces it.',
    href: `${GP}#report-renewal-and-display`,
  },
  replaced: { text: 'A request that the replaced instance accepted, or that passed steps 1 to 12, ends FAILED with STALE_INSTANCE. The Payload Manager never does this request on the replacement. It announces the replacement with a greater instance_epoch.', href: `${GP}#instance-changes` },
  reinstall: { text: 'A restart can discard stream rules. A Client that finds a restart from manager_epoch reinstalls the rules that are necessary for it.', href: `${GP}#querying-and-streaming-reports` },
  probe: { text: 'A Client can receive a new instance_epoch that it cannot show as current. Then it probes with operation NONE. Step 6 rejects the probe without effect, and the status names the current epoch.', href: `${GP}#instance-changes` },
  timesyncProbe: {
    text: 'If a Client ages reports or stamps requests on the INSTANCE_MONOTONIC basis, it keeps an estimate of the clock of the reporting component. It makes this estimate from repeated TIMESYNC exchanges, and addresses each probe to that component.',
    href: `${GP}#clock-estimates`, reading: CLOCK_NUMBERS,
  },
  timesyncAnswer: { text: 'The Payload Manager answers TIMESYNC from the clock that it uses to evaluate INSTANCE_MONOTONIC requests and cancels. It does this for all time bases of its own reports.', href: `${GP}#clock-estimates` },
  expired: {
    text: 'The Payload Manager rejects a request as EXPIRED in these conditions: request_time_usec is 0, the basis is UNKNOWN, valid_for_msec is 0 or more than 60000, the request has expired, the request is stamped later than the time of the Payload Manager by more than the tolerance, or the Payload Manager cannot evaluate the age of the request. The Payload Manager rejects a stop only if it can show that the lifetime of the stop has ended.',
    href: `${GP}#processing-order`, reading: CLOCK_NUMBERS,
  },
  profileRequest: { text: 'A Client makes a profile operation only from a capability profile that it has verified. The operation names the action or property, its payload-operation binding and the profile version. Its typed input is RFC 8785 canonical JSON of not more than 64 bytes.', href: `${GP}#operations` },
  cancel: { text: 'A Client cancels an outstanding operation with PAYLOAD_OPERATION_CANCEL, and stamps each cancel with a new time. It waits for the declared cancelResponseMsec plus the round trip. After that time, it treats the outcome as unknown.', href: `${GP}#cancellation` },
  stopWithoutBasis: { text: 'A requester can have no current TIMESYNC estimate of the Payload Manager clock and no trusted UTC. Then it stamps a stop on the UNKNOWN basis with request_time_usec 0. The age of this stop cannot be evaluated, so the Payload Manager does not reject it for its age.', href: `${GP}#stops` },
  requestWithoutBasis: {
    text: 'Only a stop can have the UNKNOWN basis with request_time_usec 0. The Payload Manager rejects all other requests with this basis as EXPIRED.', href: `${GP}#processing-order`,
    reading: 'Simulator interpretation: the specification lets a Client without a usable time basis stamp only a stop. It shows no other request from such a Client. In the simulator, the Client also sends the request of the operator on the UNKNOWN basis. This shows the rejection.',
  },
  landedState: {
    text: 'The autopilot reports the landed state of the vehicle in EXTENDED_SYS_STATE. A Client uses this state to show a protective function. It shows the function for attention while airborne or while the landed state is unknown, unless a current report shows that the function protects. It shows a caution on the ground while the function is armed or COMPLETED.',
    href: `${GP}#recovery-parachute-through-two-flights`,
    reading: 'In the simulator, the autopilot sends EXTENDED_SYS_STATE one time each second, and immediately after each change.',
  },
  systemControl: { text: 'The system manager of the vehicle publishes its controlling GCS in CONTROL_STATUS with GCS_CONTROL_STATUS_FLAGS_SYSTEM_MANAGER. A Payload Manager applies this operator control when it receives it. It keeps the latest one until a newer one replaces it.', href: `${GP}#operator-control` },
  notInControl: { text: 'At step 5, the Payload Manager rejects a request with NOT_IN_CONTROL if the request comes from another system that the operator control protocol does not let control the Payload Manager. It never rejects these for control: requests from components of its own system, stops, cancels and property reads.', href: `${GP}#operator-control` },
  requestControl: {
    text: 'A Client that receives NOT_IN_CONTROL shows it to its operator, and never requests control automatically. The Client sends MAV_CMD_REQUEST_OPERATOR_CONTROL only when the operator selects it. It sends the command to the Payload Manager, not to the system manager. A request to the system manager would give control of the full vehicle.',
    href: `${GP}#operator-control`,
    reading: 'The simulator uses these parameters: param2 1 (allow later takeover), param3 10 s, param4 the system ID of the Client.',
  },
  controlGranted: {
    text: 'A Payload Manager that supports control of its own component grants a request for it when takeover is allowed or no GCS has control. It acknowledges the request. It publishes CONTROL_STATUS for its own controlling GCS, without the system manager flag. It publishes CONTROL_STATUS on each change, and at approximately 1 Hz while that GCS has control. Otherwise, it uses the control of the system manager.',
    href: `${GP}#operator-control`,
    reading: 'The simulator uses these parameters: param2 1 (allow later takeover) if the operator does not select a different value, param3 10 s, param4 the system ID of the Client. param4 is one GCS, not a range.',
  },
  takeoverRefused: {
    text: 'If the GCS in control does not allow takeover, the Payload Manager answers the request for control with FAILED. The same command goes to the GCS in control to tell it about the request. That GCS acknowledges the command. Its operator can release control, or request control again with takeover allowed.',
    href: 'https://mavlink.io/en/messages/development.html#MAV_CMD_REQUEST_OPERATOR_CONTROL',
    reading: 'Simulator interpretation: the notice goes to the gcs_main system, component 0, because the Payload Manager does not know the GCS component. The simulator does not simulate the 10 s limit after the owner allows takeover.',
  },
  ownControlUnsupported: { text: 'It is not necessary for a Payload Manager to support control of its own component. If it does not, it answers MAV_CMD_REQUEST_OPERATOR_CONTROL with UNSUPPORTED, and applies only the control of the system manager. A GCS then sends its request to the system manager, which gives control of the full vehicle.', href: `${GP}#operator-control` },
  denied: {
    text: 'At step 5, the Payload Manager rejects with DENIED a request from a requester that it does not authorise. This also applies to a stop. It answers a cancel from such a requester with DENIED and the current stage of the target.',
    href: `${GP}#processing-order`,
    reading: 'Simulator interpretation: in the simulator, authorisation is a list of requester system IDs for each Payload Manager. Components of its own system are always authorised. The protocol lets the application set the policy. Real authentication must use MAVLink 2 signing, and the simulator does not sign frames.',
  },
  routing: { text: 'A router forwards a message with a target to the link where it received messages from that component. It forwards a message without a target to all other links. It does not change the frame, so the packet source continues to be the sender.', href: 'https://mavlink.io/en/guide/routing.html' },
  routerBroadcast: { text: 'A router that cannot decode this dialect cannot read the target of a PAYLOAD_* message. For this reason, it forwards the message on all links. Each Payload Manager behind it ignores a request that is not addressed to it. Each Client receives all reports and statuses.', href: `${GP}#several-payload-managers-and-several-payloads` },
  routerDrop: {
    text: 'This Router drops a frame if it cannot decode the message ID. HEARTBEAT and the other upstream messages continue to pass. For this reason, a command can receive an acknowledgement, but the requested report never arrives.',
    href: `${GP}#several-payload-managers-and-several-payloads`,
    reading: 'This is not a rule of the specification. The specification tells a router that cannot decode this dialect to forward on all links. The source code of ArduPilot Copter 4.7.3 (default link options) and PX4 v1.18.0 shows that they drop the frame. This result comes from the source code, not from tests in SITL. See the Router presets on the About page.',
  },
} satisfies Record<string, Rule>;
