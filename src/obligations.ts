// Who implements what: one obligation for each bullet of the dialect's "How to Implement" lists,
// and the Router's from the compatibility rule. The About page shows them by party, and
// scripts/check-obligations.mjs checks them against the pinned dialect pages.
import { GP, PM, type Rule } from './rules.ts';

export type Party = 'Client' | 'Router' | 'Payload Manager';
export type Topic = 'Discovery' | 'Reports' | 'Operations and stops' | 'Cancellation' | 'Operator control' | 'Clocks' | 'Events' | 'Catalogue and profiles' | 'Routing';

export interface Obligation {
  party: Party;
  topic: Topic;
  text: string;
  rule: Rule;
  /** The bullet it comes from: its page (GP or PM) and the start of its text, links and emphasis stripped. */
  implements?: string;
  /** Why the simulator does not show it, when it does not. */
  notSimulated?: string;
}

/** Whether `o` is the obligation of bullet `b` (scripts/implement-bullets.mjs). */
export const bulletOf = (o: Obligation, b: { doc: string; party: string; text: string }) =>
  !!o.implements && o.party === b.party && o.implements === `${b.doc}: ${b.text.slice(0, o.implements.length - b.doc.length - 2)}`;

const IMPLEMENT_GP = `${GP}#how-to-implement-the-payload-manager-interface`;
const CLIENT_GP = `${GP}#how-to-implement-the-client-interface`;
const IMPLEMENT_PM = `${PM}#how-to-implement-the-payload-manager-interface`;
const CLIENT_PM = `${PM}#how-to-implement-the-client-interface`;
const pm = (topic: Topic, implements_: string, text: string, href = IMPLEMENT_GP, notSimulated?: string): Obligation =>
  ({ party: 'Payload Manager', topic, implements: implements_, text, rule: { text: 'How to Implement the Payload Manager Interface', href }, ...(notSimulated && { notSimulated }) });
const client = (topic: Topic, implements_: string, text: string, href = CLIENT_GP): Obligation =>
  ({ party: 'Client', topic, implements: implements_, text, rule: { text: 'How to Implement the Client Interface', href } });

const GATEWAY = 'Gateways are out of scope. A Router forwards frames without changes.';
const ESAD = 'ESAD-specific messages and the esad binding are out of scope. The ESAD Example uses only generic operations.';

export const OBLIGATIONS: Obligation[] = [
  pm('Discovery', 'GP: PAYLOAD_CATALOGUE_STATUS and PAYLOAD_INFO after startup', 'Send PAYLOAD_CATALOGUE_STATUS and the PAYLOAD_INFO of each function after startup, after each change, and on request.'),
  pm('Discovery', 'GP: PAYLOAD_INFO advertising the generic DISARM', 'Send PAYLOAD_INFO with each capability flag that applies to the function: DISARM, DEACTIVATE, RESOURCE, SELF_ACTIVATING and PROTECTIVE.'),
  pm('Reports', 'GP: PAYLOAD_STATE, and PAYLOAD_RESOURCE, PAYLOAD_INHIBIT, and PAYLOAD_MEASUREMENT', 'Send PAYLOAD_STATE, and each PAYLOAD_RESOURCE, PAYLOAD_INHIBIT and PAYLOAD_MEASUREMENT that the function advertises, on request, on schedule and on each change.'),
  pm('Reports', 'GP: PAYLOAD_STATE.change_source and the requester', 'In PAYLOAD_STATE, send change_source and the requester of the latest lifecycle change, and self_activation.'),
  pm('Reports', 'GP: PAYLOAD_INHIBIT.measurement_role whenever', 'Set PAYLOAD_INHIBIT.measurement_role when the inhibition names a measurement.'),
  pm('Reports', 'GP: Renewals of PAYLOAD_STATE', 'Renew PAYLOAD_STATE and each PAYLOAD_INHIBIT from the reserve, at least two times in each validity period.'),
  pm('Reports', 'GP: One-shot replies from the budget', 'Answer each query from the spare budget. If the replies do not fit in the reply window, answer TEMPORARILY_REJECTED.'),
  pm('Operations and stops', 'GP: PAYLOAD_OPERATION_STATUS in answer to requests and cancels', 'Answer each PAYLOAD_OPERATION_REQUEST and PAYLOAD_OPERATION_CANCEL with PAYLOAD_OPERATION_STATUS, addressed to its packet source.'),
  pm('Operations and stops', 'GP: ESAD_ARMING to carry out the generic DISARM', 'Send ESAD_ARMING to do the generic DISARM of a store that the esad binding arms.', IMPLEMENT_GP, ESAD),
  pm('Events', 'GP: EVENT for each bound event', 'Send EVENT for each bound event, and CURRENT_EVENT_SEQUENCE.'),
  pm('Operations and stops', 'GP: PAYLOAD_OPERATION_REQUEST, classified and checked', 'Check each PAYLOAD_OPERATION_REQUEST in the processing order, keep its record, and accept a stop under the exceptions for stops.'),
  pm('Cancellation', 'GP: PAYLOAD_OPERATION_CANCEL, in the order', 'Check each PAYLOAD_OPERATION_CANCEL in the cancellation order, and answer it within the declared time.'),
  pm('Events', 'GP: REQUEST_EVENT, answered with EVENT', 'Answer REQUEST_EVENT with EVENT or RESPONSE_EVENT_ERROR.'),
  pm('Operator control', 'GP: CONTROL_STATUS, where the system uses', 'Keep the latest CONTROL_STATUS, and use it to reject requests from other systems with NOT_IN_CONTROL.'),
  pm('Operations and stops', 'GP: ESAD_STATE from each ESAD', 'Read ESAD_STATE from each ESAD to get the challenge that is necessary for a store DISARM.', IMPLEMENT_GP, ESAD),
  pm('Clocks', 'GP: TIMESYNC, answered from the clock', 'Answer TIMESYNC from the clock that evaluates INSTANCE_MONOTONIC requests, for all time bases of the reports.'),
  pm('Reports', 'GP: MAV_CMD_REQUEST_MESSAGE and MAV_CMD_SET_MESSAGE_INTERVAL, with', 'Answer MAV_CMD_REQUEST_MESSAGE and MAV_CMD_SET_MESSAGE_INTERVAL with the payload selectors.'),
  pm('Catalogue and profiles', 'PM: COMPONENT_METADATA, listing', 'Send COMPONENT_METADATA, and list COMP_METADATA_TYPE_PAYLOAD_CATALOGUE in the general metadata file.', IMPLEMENT_PM),
  pm('Discovery', 'PM: PAYLOAD_CATALOGUE_STATUS after startup', 'Send PAYLOAD_CATALOGUE_STATUS with the definition manifest digest of the release. Answer a request for it within 1000 ms.', IMPLEMENT_PM),
  pm('Catalogue and profiles', 'PM: The catalogue, published', 'Publish the catalogue as one complete file for each change.', IMPLEMENT_PM),
  pm('Catalogue and profiles', 'PM: Each capability profile as its exact', 'Serve each capability profile as its exact published bytes.', IMPLEMENT_PM),
  pm('Events', 'PM: The events metadata, listed', 'Serve the events metadata, listed as COMP_METADATA_TYPE_EVENTS, when the Payload Manager sends bound events.', IMPLEMENT_PM),
  pm('Catalogue and profiles', 'PM: MAV_CMD_REQUEST_MESSAGE for COMPONENT_METADATA and', 'Answer MAV_CMD_REQUEST_MESSAGE for COMPONENT_METADATA and PAYLOAD_CATALOGUE_STATUS. Answer MAV_CMD_SET_MESSAGE_INTERVAL for PAYLOAD_CATALOGUE_STATUS.', IMPLEMENT_PM),

  client('Discovery', 'GP: MAV_CMD_REQUEST_MESSAGE for COMPONENT_METADATA, PAYLOAD_CATALOGUE_STATUS', 'Send MAV_CMD_REQUEST_MESSAGE for COMPONENT_METADATA, PAYLOAD_CATALOGUE_STATUS and PAYLOAD_INFO at startup.'),
  client('Reports', 'GP: MAV_CMD_REQUEST_MESSAGE and MAV_CMD_SET_MESSAGE_INTERVAL with', 'Query reports with MAV_CMD_REQUEST_MESSAGE and schedule them with MAV_CMD_SET_MESSAGE_INTERVAL, with the selector parameters. Make a query narrower after TEMPORARILY_REJECTED. Reinstall the rules after a restart.'),
  client('Operations and stops', 'GP: PAYLOAD_OPERATION_REQUEST with a request_id', 'Send PAYLOAD_OPERATION_REQUEST with a unique request_id and session_id. After TEMPORARILY_REJECTED, send the identical request again. Probe a new epoch with operation NONE.'),
  client('Operations and stops', 'GP: A generic DISARM or DEACTIVATE, offered', 'Offer the generic DISARM or DEACTIVATE to the operator. Send it only when the operator decides.'),
  client('Operator control', 'GP: In multi-owner mode', 'In multi-owner mode, offer an action of another service only while the Client is gcs_main. This applies to an action that arms or activates a function, or that disarms or deactivates a protective function.'),
  client('Operations and stops', 'GP: An identical repeat under the same key', 'Send an identical repeat under the same key to find a lost outcome. Do not use a new request_id for an unsafe operation.'),
  client('Cancellation', 'GP: PAYLOAD_OPERATION_CANCEL, never for a stop', 'Do not send PAYLOAD_OPERATION_CANCEL for a stop. After a cancel, wait for the declared time plus the round trip.'),
  client('Operator control', 'GP: MAV_CMD_REQUEST_OPERATOR_CONTROL, only when', 'Send MAV_CMD_REQUEST_OPERATOR_CONTROL to the Payload Manager only when the operator selects it.'),
  client('Events', 'GP: REQUEST_EVENT for missed events', 'Send REQUEST_EVENT for missed events.'),
  client('Clocks', 'GP: TIMESYNC, repeatedly', 'Send TIMESYNC at intervals to each reporting component that uses INSTANCE_MONOTONIC, and keep a clock estimate for each.'),
  { ...client('Routing', 'GP: A report or status whose original or responder IDs', 'Accept a report or status with original or responder IDs different from its packet source only from a Gateway on the trust list.'), notSimulated: GATEWAY },
  client('Discovery', 'GP: A new instance_epoch in PAYLOAD_INFO', 'Keep a new instance_epoch pending until the Client has evidence that the instance is live. Do not combine two epochs.'),
  client('Reports', 'GP: PAYLOAD_STATE, PAYLOAD_RESOURCE, PAYLOAD_INHIBIT, and PAYLOAD_MEASUREMENT, each shown', 'Show each PAYLOAD_STATE, PAYLOAD_RESOURCE, PAYLOAD_INHIBIT and PAYLOAD_MEASUREMENT with its own freshness. Do not show a stale report as current.'),
  client('Reports', 'GP: A REMAINING_UNTIL_CLEAR measurement', 'Show a REMAINING_UNTIL_CLEAR measurement as a countdown. Treat the inhibition as active until a current report shows CLEAR.'),
  client('Reports', 'GP: The most recent report of an armed or active state', 'Keep the last armed, active or protective report in view, marked as not current, until a newer report replaces it.'),
  client('Operations and stops', 'GP: PAYLOAD_OPERATION_STATUS, accepted only', 'Accept a PAYLOAD_OPERATION_STATUS only when its full status key matches. Do not replace a final stage (COMPLETED, FAILED or CANCELLED).'),
  client('Cancellation', 'GP: A status answering a cancel', 'Apply a cancel refusal only when its cancel_time_usec is that of the latest cancel.'),
  client('Operations and stops', 'GP: PAYLOAD_STATE and PAYLOAD_OPERATION_STATUS as separate', 'Treat PAYLOAD_STATE and PAYLOAD_OPERATION_STATUS as separate observations.'),
  client('Reports', 'GP: SELF_ACTIVATING in PAYLOAD_INFO', 'Show that a function with SELF_ACTIVATING in PAYLOAD_INFO can activate without a request. Show a caution on the ground.'),
  client('Reports', 'GP: PROTECTIVE in PAYLOAD_INFO', 'Show a function with PROTECTIVE in PAYLOAD_INFO from landed_state in EXTENDED_SYS_STATE: attention in the air, caution on the ground.'),
  client('Operations and stops', 'GP: PREEMPTED, read as', 'Read PREEMPTED with its cause in preempting_change_source. Show NOT_IN_CONTROL to the operator. Do not send an automatic control request in answer to it.'),
  client('Operations and stops', 'GP: COMMAND_ACK, whose ACCEPTED', 'Read ACCEPTED in COMMAND_ACK only as a confirmation of the command.'),
  client('Reports', 'GP: STATUSTEXT reporting a suspended', 'Read STATUSTEXT to find suspended and resumed rules.'),
  client('Events', 'GP: EVENT, CURRENT_EVENT_SEQUENCE, and RESPONSE_EVENT_ERROR', 'Find gaps from EVENT and CURRENT_EVENT_SEQUENCE, and request the missed events again. Use each event only as a notification.'),
  client('Catalogue and profiles', 'PM: MAV_CMD_REQUEST_MESSAGE for COMPONENT_METADATA (', 'Send MAV_CMD_REQUEST_MESSAGE for COMPONENT_METADATA.', CLIENT_PM),
  client('Catalogue and profiles', 'PM: MAV_CMD_REQUEST_MESSAGE for PAYLOAD_CATALOGUE_STATUS at least', 'Send MAV_CMD_REQUEST_MESSAGE for PAYLOAD_CATALOGUE_STATUS at least one time in each verification period to keep the inventory lease. Use a new request_id and session_id each time.', CLIENT_PM),
  client('Catalogue and profiles', 'PM: The catalogue and each profile, within', 'Fetch the catalogue and each profile within the transfer limits, and validate them in the specified order.', CLIENT_PM),
  client('Events', 'PM: The events metadata of each component', 'Fetch the events metadata of each component that sends bound events.', CLIENT_PM),
  client('Catalogue and profiles', 'PM: Only definitions and schema versions', 'Use only the definitions and schema versions that the Client supports.', CLIENT_PM),
  client('Catalogue and profiles', 'PM: Caches keyed', 'Key and replace caches only as Caching defines.', CLIENT_PM),
  client('Catalogue and profiles', 'PM: Stale or invalid metadata', 'Show stale or invalid metadata as stale or invalid. Make no completeness or safety conclusions from it.', CLIENT_PM),
  client('Catalogue and profiles', 'PM: An unusable profile', 'Show the capabilities of an unusable profile as unsupported. Do not guess.', CLIENT_PM),
  client('Discovery', 'PM: PAYLOAD_CATALOGUE_STATUS, whose definition_manifest_sha256', 'Check definition_manifest_sha256 in PAYLOAD_CATALOGUE_STATUS before you read a PAYLOAD_* value. Renew the lease only from a matching solicited reply.', CLIENT_PM),
  client('Catalogue and profiles', 'PM: PAYLOAD_INFO, to which a catalogue entry', 'Apply a catalogue entry only when its identifiers match PAYLOAD_INFO.', CLIENT_PM),

  {
    party: 'Router', topic: 'Routing',
    text: 'Decode the dialect, or forward the frames that the Router cannot decode. If a router drops these frames, the service stops, and the link shows no cause.',
    rule: { text: 'Several Payload Managers and Several Payloads', href: `${GP}#several-payload-managers-and-several-payloads` },
  },
  {
    party: 'Router', topic: 'Operator control',
    text: 'Forward CONTROL_STATUS (development.xml) when the system uses operator control. As the system manager, send CONTROL_STATUS.',
    rule: { text: 'Operator Control', href: `${GP}#operator-control` },
  },
  {
    party: 'Router', topic: 'Reports',
    text: 'Send EXTENDED_SYS_STATE with landed_state. The Clients use landed_state to show protective functions.',
    rule: { text: 'How to Implement the Client Interface', href: CLIENT_GP },
  },
];
