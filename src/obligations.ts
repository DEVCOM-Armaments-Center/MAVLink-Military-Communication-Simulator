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
  pm('Discovery', 'GP: PAYLOAD_CATALOGUE_STATUS and PAYLOAD_INFO after startup', 'Send PAYLOAD_CATALOGUE_STATUS and each PAYLOAD_INFO after startup, after each change, and when requested.'),
  pm('Discovery', 'GP: PAYLOAD_INFO advertising the generic DISARM', 'Advertise DISARM, DEACTIVATE, RESOURCE, SELF_ACTIVATING and PROTECTIVE where they apply to the function.'),
  pm('Reports', 'GP: PAYLOAD_STATE, and PAYLOAD_RESOURCE, PAYLOAD_INHIBIT, and PAYLOAD_MEASUREMENT', 'Send each report that the function advertises when requested, when scheduled and when it changes.'),
  pm('Reports', 'GP: PAYLOAD_STATE.change_source and the requester', 'Report the change source and requester of the latest lifecycle change, and self_activation.'),
  pm('Reports', 'GP: PAYLOAD_INHIBIT.measurement_role whenever', 'Set measurement_role when an inhibition names a measurement.'),
  pm('Reports', 'GP: Renewals of PAYLOAD_STATE', 'Renew PAYLOAD_STATE and each PAYLOAD_INHIBIT from the reserve, at least two times in each validity period.'),
  pm('Reports', 'GP: One-shot replies from the budget', 'Answer queries from the spare budget, or answer TEMPORARILY_REJECTED.'),
  pm('Operations and stops', 'GP: PAYLOAD_OPERATION_STATUS in answer to requests and cancels', 'Answer each request and cancel with PAYLOAD_OPERATION_STATUS to its packet source.'),
  pm('Operations and stops', 'GP: ESAD_ARMING to carry out the generic DISARM', 'Use ESAD_ARMING to disarm a store that was armed through the esad binding.', IMPLEMENT_GP, ESAD),
  pm('Events', 'GP: EVENT for each bound event', 'Send EVENT for each bound event, and CURRENT_EVENT_SEQUENCE.'),
  pm('Operations and stops', 'GP: PAYLOAD_OPERATION_REQUEST, classified and checked', 'Check each request in the processing order, keep records, and accept stops with their exceptions.'),
  pm('Cancellation', 'GP: PAYLOAD_OPERATION_CANCEL, in the order', 'Check each cancel in the cancellation order and answer within the declared time.'),
  pm('Events', 'GP: REQUEST_EVENT, answered with EVENT', 'Answer REQUEST_EVENT with EVENT or RESPONSE_EVENT_ERROR.'),
  pm('Operator control', 'GP: CONTROL_STATUS, where the system uses', 'Apply the latest CONTROL_STATUS, and reject requests from other systems with NOT_IN_CONTROL.'),
  pm('Operations and stops', 'GP: ESAD_STATE from each ESAD', 'Read ESAD_STATE for the challenge that is necessary for a store DISARM.', IMPLEMENT_GP, ESAD),
  pm('Clocks', 'GP: TIMESYNC, answered from the clock', 'Answer TIMESYNC from the clock that evaluates INSTANCE_MONOTONIC requests, for all time bases of the reports.'),
  pm('Reports', 'GP: MAV_CMD_REQUEST_MESSAGE and MAV_CMD_SET_MESSAGE_INTERVAL, with', 'Answer MAV_CMD_REQUEST_MESSAGE and MAV_CMD_SET_MESSAGE_INTERVAL with the payload selectors.'),
  pm('Catalogue and profiles', 'PM: COMPONENT_METADATA, listing', 'Send COMPONENT_METADATA, and list the catalogue in the general metadata file.', IMPLEMENT_PM),
  pm('Discovery', 'PM: PAYLOAD_CATALOGUE_STATUS after startup', 'Send PAYLOAD_CATALOGUE_STATUS with the manifest digest. Answer a request within 1000 ms.', IMPLEMENT_PM),
  pm('Catalogue and profiles', 'PM: The catalogue, published', 'Publish the catalogue as one complete file for each change.', IMPLEMENT_PM),
  pm('Catalogue and profiles', 'PM: Each capability profile as its exact', 'Serve each capability profile as its exact published bytes.', IMPLEMENT_PM),
  pm('Events', 'PM: The events metadata, listed', 'Serve the events metadata when it sends bound events.', IMPLEMENT_PM),
  pm('Catalogue and profiles', 'PM: MAV_CMD_REQUEST_MESSAGE for COMPONENT_METADATA and', 'Answer requests for COMPONENT_METADATA and PAYLOAD_CATALOGUE_STATUS.', IMPLEMENT_PM),

  client('Discovery', 'GP: MAV_CMD_REQUEST_MESSAGE for COMPONENT_METADATA, PAYLOAD_CATALOGUE_STATUS', 'Request COMPONENT_METADATA, PAYLOAD_CATALOGUE_STATUS and PAYLOAD_INFO at startup.'),
  client('Reports', 'GP: MAV_CMD_REQUEST_MESSAGE and MAV_CMD_SET_MESSAGE_INTERVAL with', 'Query and schedule reports with selectors. Make a rejected query narrower. Reinstall rules after a restart.'),
  client('Operations and stops', 'GP: PAYLOAD_OPERATION_REQUEST with a request_id', 'Send requests with a unique request_id and session_id. Resend after TEMPORARILY_REJECTED, and probe a new epoch with NONE.'),
  client('Operations and stops', 'GP: A generic DISARM or DEACTIVATE, offered', 'Offer the generic stop to the operator, and send it only on the operator’s decision.'),
  client('Operator control', 'GP: In multi-owner mode', 'In multi-owner mode, offer arming through another service only while it is gcs_main.'),
  client('Operations and stops', 'GP: An identical repeat under the same key', 'Find a lost outcome with an identical repeat. Never use a new request_id for an unsafe operation.'),
  client('Cancellation', 'GP: PAYLOAD_OPERATION_CANCEL, never for a stop', 'Cancel only operations that are not stops. Wait for the declared time plus the round trip.'),
  client('Operator control', 'GP: MAV_CMD_REQUEST_OPERATOR_CONTROL, only when', 'Request control from the Payload Manager only when the operator selects it.'),
  client('Events', 'GP: REQUEST_EVENT for missed events', 'Request missed events again.'),
  client('Clocks', 'GP: TIMESYNC, repeatedly', 'Keep a TIMESYNC estimate of each reporting component that uses INSTANCE_MONOTONIC.'),
  { ...client('Routing', 'GP: A report or status whose original or responder IDs', 'Accept a report under another identity only from a trusted Gateway.'), notSimulated: GATEWAY },
  client('Discovery', 'GP: A new instance_epoch in PAYLOAD_INFO', 'Keep a new instance_epoch pending until there is evidence that it is live. Never combine two epochs.'),
  client('Reports', 'GP: PAYLOAD_STATE, PAYLOAD_RESOURCE, PAYLOAD_INHIBIT, and PAYLOAD_MEASUREMENT, each shown', 'Show each report with its own freshness. Never show a stale report as current.'),
  client('Reports', 'GP: A REMAINING_UNTIL_CLEAR measurement', 'Show REMAINING_UNTIL_CLEAR as a countdown, and the inhibition active until CLEAR.'),
  client('Reports', 'GP: The most recent report of an armed or active state', 'Continue to show the last armed, active or protective report, marked not current, until a newer report arrives.'),
  client('Operations and stops', 'GP: PAYLOAD_OPERATION_STATUS, accepted only', 'Accept a status only on its full key. Never replace a final stage.'),
  client('Cancellation', 'GP: A status answering a cancel', 'Apply a cancel refusal only for the latest cancel.'),
  client('Operations and stops', 'GP: PAYLOAD_STATE and PAYLOAD_OPERATION_STATUS as separate', 'Treat state and status as separate observations.'),
  client('Reports', 'GP: SELF_ACTIVATING in PAYLOAD_INFO', 'Show that a function can activate without a request, and show a caution on the ground.'),
  client('Reports', 'GP: PROTECTIVE in PAYLOAD_INFO', 'Show a protective function from landed_state: attention in the air, caution on the ground.'),
  client('Operations and stops', 'GP: PREEMPTED, read as', 'Read PREEMPTED with its cause. Show NOT_IN_CONTROL to the operator, and never answer it automatically.'),
  client('Operations and stops', 'GP: COMMAND_ACK, whose ACCEPTED', 'Read COMMAND_ACK ACCEPTED as a confirmation of the command only.'),
  client('Reports', 'GP: STATUSTEXT reporting a suspended', 'Read STATUSTEXT for suspended and resumed rules.'),
  client('Events', 'GP: EVENT, CURRENT_EVENT_SEQUENCE, and RESPONSE_EVENT_ERROR', 'Find gaps in events and request the missed events again. Use each event only as a notification.'),
  client('Catalogue and profiles', 'PM: MAV_CMD_REQUEST_MESSAGE for COMPONENT_METADATA (', 'Request COMPONENT_METADATA.', CLIENT_PM),
  client('Catalogue and profiles', 'PM: MAV_CMD_REQUEST_MESSAGE for PAYLOAD_CATALOGUE_STATUS at least', 'Poll PAYLOAD_CATALOGUE_STATUS one time in each verification period to keep the inventory lease.', CLIENT_PM),
  client('Catalogue and profiles', 'PM: The catalogue and each profile, within', 'Fetch the catalogue and profiles within the limits, and validate them in order.', CLIENT_PM),
  client('Events', 'PM: The events metadata of each component', 'Fetch the events metadata of each component that sends bound events.', CLIENT_PM),
  client('Catalogue and profiles', 'PM: Only definitions and schema versions', 'Use only definitions and schema versions it supports.', CLIENT_PM),
  client('Catalogue and profiles', 'PM: Caches keyed', 'Key and replace caches only as Caching defines.', CLIENT_PM),
  client('Catalogue and profiles', 'PM: Stale or invalid metadata', 'Show stale or invalid metadata as such, with no completeness or safety conclusions.', CLIENT_PM),
  client('Catalogue and profiles', 'PM: An unusable profile', 'Show the capabilities of an unusable profile as unsupported. Do not guess.', CLIENT_PM),
  client('Discovery', 'PM: PAYLOAD_CATALOGUE_STATUS, whose definition_manifest_sha256', 'Check the manifest digest before you read a PAYLOAD_* value. Renew the lease only from a matching solicited reply.', CLIENT_PM),
  client('Catalogue and profiles', 'PM: PAYLOAD_INFO, to which a catalogue entry', 'Apply a catalogue entry only when its identifiers match PAYLOAD_INFO.', CLIENT_PM),

  {
    party: 'Router', topic: 'Routing',
    text: 'Be built with the dialect, or forward frames that it cannot decode. A router that drops these frames stops the service, and no message on the link tells why.',
    rule: { text: 'Several Payload Managers and Several Payloads', href: `${GP}#several-payload-managers-and-several-payloads` },
  },
  {
    party: 'Router', topic: 'Operator control',
    text: 'Pass CONTROL_STATUS (development.xml) where the system uses operator control. As the system manager, send it.',
    rule: { text: 'Operator Control', href: `${GP}#operator-control` },
  },
  {
    party: 'Router', topic: 'Reports',
    text: 'Send EXTENDED_SYS_STATE with landed_state. Clients use it for protective functions.',
    rule: { text: 'How to Implement the Client Interface', href: CLIENT_GP },
  },
];
