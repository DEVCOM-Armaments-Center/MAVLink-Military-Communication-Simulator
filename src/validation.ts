// What the engine checks before simulating a Project, and what the configured payload must
// implement. Refusals: the configurations the specification forbids, each with its rule.
// Requirements: messages, behaviours, services and storage, each with its rule; factual costs
// only, never a RAM estimate.
import { CATALOGUE_PATH, CATALOGUE_RULES, catalogueDocument, catalogueRefusals, fileBytes, generalMetadata } from './catalogue.ts';
import { CURRENT_SEQUENCE_MS, EVENTS_PATH, EVENT_RULES, TOOLING_DATA_BYTES, boundEvents, eventDataBytes, eventIds, eventKey, eventRefusals, eventsMetadata } from './events.ts';
import { AUTOPILOT } from './control.ts';
import { DATA_MAX as FTP_DATA_BYTES, FTP_RULES } from './ftp.ts';
import { canReportActive, canReportArmed, stopOf, traitsOf } from './lifecycle.ts';
import type { FunctionDecl, PayloadManagerDecl, Presets, Project } from './project.ts';
import { profilePath } from './profiles.ts';
import presets from '../presets.json' with { type: 'json' };
import { BITS_PER_BYTE, DEFAULT_BPS } from './engine.ts';
import { INHIBIT_RENEW_MS, INHIBIT_RULES, INHIBIT_VALID_MS } from './inhibitions.ts';
import { RENEW_MS, VALID_MS } from './manager.ts';
import { GP, MESSAGES, PM, type Rule, RULES } from './rules.ts';
import { STREAM_RULES } from './streams.ts';
import { wire } from './release.ts';

// "Can report ARMED / ACTIVE" is not on the wire; lifecycle.ts derives it from the flags and the pattern.
const DERIVED = 'Simulator interpretation: the specification does not give a rule for this condition. No message tells if a function can report ARMED or ACTIVE. In the simulator, a function can report ARMED when it advertises ARM or DISARM. It can report ACTIVE when its activation pattern is CONTINUOUS. Its activations can be stopped while they run if a profile action that activates, or its generic ACTIVATE, is declared cancellable.';

export const VALIDATION_RULES = {
  disarm: { text: 'A function that can report ARMED advertises the generic DISARM.', href: `${GP}#stops`, reading: DERIVED },
  deactivate: { text: 'A function that can report ACTIVE, or whose discrete activations can be stopped while they run, advertises the generic DEACTIVATE.', href: `${GP}#stops`, reading: DERIVED },
  resource: { text: 'A multiple-use function advertises RESOURCE.', href: `${GP}#operations` },
  catalogue: {
    text: 'The catalogue entry of a function lists its inhibition and measurement records.', href: `${PM}#binding-entries-to-functions`,
    reading: 'Simulator interpretation: the specification treats a missing catalogue as a degraded state (the inventory is unknown), not as an invalid configuration. In the simulator, a Runtime-only Payload Manager cannot advertise INHIBIT or MEASUREMENT.',
  },
  clientIdentity: { text: 'A Client matches a status to its request with the system and component ID of the requester. Two Clients with the same identity cannot identify their own requests. Each Client must use a different MAVLink component identity.', href: `${MESSAGES}#PAYLOAD_OPERATION_STATUS` },
  componentIdentity: { text: 'Each Payload Manager owns its own namespace under its MAVLink system and component ID. A router sends a message to the component that its target names. For this reason, two components must not have the same identity.', href: `${GP}#several-payload-managers-and-several-payloads` },
} satisfies Record<string, Rule>;

/** A cancellable activation: a profile action that activates, or a generic ACTIVATE its catalogue entry declares cancellable. */
const stoppableActivation = (m: PayloadManagerDecl, payloadId: number, f: FunctionDecl) =>
  (f.profiles ?? []).some((d) => (d.actions ?? []).some((a: any) => a.lifecycleEffect === 'activate' && a.cancellable))
  || !!m.catalogue?.payloads?.find((e: any) => e.payloadId === payloadId)?.functions?.find((e: any) => e.functionId === f.functionId)?.genericOperations?.activate?.cancellable;

/** `at`: the JSON Pointer of the object a refusal concerns, so that an editor can show it there. */
export function refusals(project: Project): { text: string; rule: Rule; at?: string }[] {
  const out: { text: string; rule: Rule; at?: string }[] = [];
  // Payload Managers first, so that a pair of Clients keeps the rule about telling their requests apart.
  const components = [...project.payloadManagers.map((m, i) => ({ ...m, at: `/payloadManagers/${i}`, noun: 'component', rule: VALIDATION_RULES.componentIdentity })),
    ...(project.operatorControl ? [{ ...project.operatorControl.systemManager, at: '/operatorControl', noun: 'component', rule: VALIDATION_RULES.componentIdentity }]
      : project.landedState ? [{ ...AUTOPILOT, systemId: project.payloadManagers[0]?.systemId ?? 1, at: '/landedState', noun: 'component', rule: VALIDATION_RULES.componentIdentity }] : []), ...project.clients.map((c, i) => ({ ...c, at: `/clients/${i}`, noun: 'Client', rule: VALIDATION_RULES.clientIdentity }))];
  components.forEach((c, i) => {
    for (const earlier of components.slice(0, i).filter((e) => e.systemId === c.systemId && e.componentId === c.componentId)) {
      out.push({ text: `${earlier.name} and ${c.name} both use MAVLink identity ${c.systemId}/${c.componentId}. Give each ${earlier.noun} its own system or component ID.`, rule: earlier.rule, at: c.at });
    }
  });
  project.payloadManagers.forEach((m, i) => m.payloads.forEach((p, j) => p.functions.forEach((f, k) => {
    const t = traitsOf(f.capabilityFlags, f.activationPattern);
    const name = `${m.name}, ${p.label}: ${f.label}`;
    const at = `/payloadManagers/${i}/payloads/${j}/functions/${k}`;
    if (canReportArmed(t) && !t.flags.has('DISARM')) out.push({ text: `${name} can report ARMED but does not advertise DISARM.`, rule: VALIDATION_RULES.disarm, at });
    if (canReportActive(t) && !t.flags.has('DEACTIVATE')) out.push({ text: `${name} can report ACTIVE but does not advertise DEACTIVATE.`, rule: VALIDATION_RULES.deactivate, at });
    else if (stoppableActivation(m, p.payloadId, f) && !t.flags.has('DEACTIVATE')) out.push({ text: `${name} has an activation that can be stopped while it runs, but does not advertise DEACTIVATE.`, rule: VALIDATION_RULES.deactivate, at });
    if (t.pattern === 'MULTIPLE' && !t.flags.has('RESOURCE')) out.push({ text: `${name} is MULTIPLE but does not advertise RESOURCE.`, rule: VALIDATION_RULES.resource, at });
    // engine.ts adds a catalogue for INHIBIT and MEASUREMENT first, so a Runtime-only Payload Manager never advertises them.
    for (const flag of ['INHIBIT', 'MEASUREMENT']) {
      if (t.flags.has(flag) && !m.catalogue) out.push({ text: `${name} advertises ${flag}. A function with ${flag} must have a catalogue, and a Runtime-only Payload Manager has no catalogue.`, rule: VALIDATION_RULES.catalogue, at });
    }
  })));
  const of = (refuse: typeof catalogueRefusals) => project.payloadManagers.flatMap((m, i) => refuse(m).map((r) => ({ ...r, at: `/payloadManagers/${i}` })));
  return [...out, ...of(catalogueRefusals), ...of(eventRefusals)];
}

export type Tier = 'Runtime-only Payload Manager' | 'Catalogue Payload Manager';
export type RequirementGroup = 'Messages to send' | 'Messages to handle' | 'Processing order' | 'MAVLink FTP' | 'Services' | 'Storage' | 'Cancellation' | 'Link budget' | 'Aircraft must';
export interface Requirement {
  /** The Payload Manager's id, or AIRCRAFT for what the aircraft side of the Connector must do. */
  manager: string;
  group: RequirementGroup;
  text: string;
  rule: Rule;
  /** The obligations (src/obligations.ts) this item carries out. */
  implements?: string[];
}

/** The `manager` of a requirement on the aircraft side: the Router and the autopilot. */
export const AIRCRAFT = 'aircraft';
const IMPLEMENT = `${GP}#how-to-implement-the-payload-manager-interface`;
const RUNTIME_ONLY_FTP =
  'Simulator interpretation: the specification has no rule for a Payload Manager without a catalogue. It tells the Payload Manager to host the catalogue ' +
  '“preferably on the vehicle over MAVLink FTP”. A Runtime-only Payload Manager publishes no catalogue and no metadata files. For this reason, it has no MAVLink FTP server.';
const NUMBERS =
  'Numbers that the simulator selected, as examples. The specification does not set these numbers. Your TDP sets its own numbers. Frame lengths are the maximum lengths of the dialect, ' +
  'with 12 bytes of MAVLink 2 header and checksum, and 13 more bytes when signed. The link uses 10 bits for each byte.';
const TIMESYNC_TRUSTED_UTC =
  'Simulator interpretation: in the simulator, a Payload Manager on trusted UTC trusts the UTC of all Clients. For this reason, no simulated Client sends it TIMESYNC, and it answers none. A real Payload Manager answers TIMESYNC for all time bases of its reports.';

/** Each manager's tier: a catalogue section makes it a Catalogue Payload Manager. */
export const tiers = (project: Project): Record<string, Tier> =>
  Object.fromEntries(project.payloadManagers.map((m) => [m.id, m.catalogue ? 'Catalogue Payload Manager' : 'Runtime-only Payload Manager']));

export function requirements(project: Project): Requirement[] {
  return [...project.payloadManagers.flatMap((m) => managerRequirements(m, project)), ...aircraftRequirements(project)];
}

const WIRE = new Map(wire.messages.map((m) => [m.name, m.max_length]));
/** A message's longest MAVLink 2 frame, unsigned and signed. */
export const frameBytes = (name: string) => ({ unsigned: WIRE.get(name)! + 12, signed: WIRE.get(name)! + 25 });

function managerRequirements(m: PayloadManagerDecl, project: Project): Requirement[] {
  const out: Requirement[] = [];
  const add = (group: RequirementGroup, text: string, rule: Rule, ...implements_: string[]) =>
    out.push({ manager: m.id, group, text, rule, ...(implements_.length && { implements: implements_ }) });
  const fns = m.payloads.flatMap((p) => p.functions.map((f) => ({
    name: `${p.label}: ${f.label}`, t: traitsOf(f.capabilityFlags, f.activationPattern), f,
    entry: m.catalogue?.payloads?.find((e: any) => e.payloadId === p.payloadId)?.functions?.find((e: any) => e.functionId === f.functionId),
  }))).map((x) => ({ ...x, generic: x.entry?.genericOperations ?? {} }));
  const profiles = [...new Map(fns.flatMap(({ f }) => f.profiles ?? []).map((d) => [profilePath(d), d])).values()];
  // Cancellable as declared: profile actions in their profile, generic operations in genericOperations.
  const cancellable = fns.flatMap(({ name, f, generic }) => [
    ...(f.profiles ?? []).flatMap((d) => (d.actions ?? []).filter((a: any) => a.cancellable).map((a: any) => `${name} ${a.name} (${a.cancelResponseMsec} ms)`)),
    ...Object.entries(generic).filter(([, g]: [string, any]) => g.cancellable).map(([op, g]: [string, any]) => `${name} ${op} (${g.cancelResponseMsec} ms)`),
  ]);
  const any = (flag: string) => fns.some((f) => f.t.flags.has(flag));
  const inhibits = fns.reduce((n, { entry }) => n + (entry?.inhibitions?.length ?? 0), 0);
  const events = boundEvents(m.payloads);
  const eventsFile = fileBytes(eventsMetadata(m.componentId, m.payloads)).length;
  const catalogue = m.catalogue && fileBytes(catalogueDocument(m, m.payloads, 1));
  const sent = ['HEARTBEAT', 'PAYLOAD_CATALOGUE_STATUS', 'PAYLOAD_INFO', 'PAYLOAD_STATE', 'PAYLOAD_OPERATION_STATUS', 'COMMAND_ACK', 'STATUSTEXT', 'TIMESYNC'];

  add('Messages to send', 'HEARTBEAT one time each second. It describes the Payload Manager component, so that Clients find it and send it their discovery requests.', RULES.heartbeat);
  if (catalogue) {
    add('Messages to send', 'PAYLOAD_CATALOGUE_STATUS AVAILABLE with the revision, CRC, payload count and function count of the catalogue. At each change, increase the revision and replace the file.', CATALOGUE_RULES.status, 'PM: PAYLOAD_CATALOGUE_STATUS after startup');
    add('Messages to send', `COMPONENT_METADATA with the URI and CRC of the general metadata file. This file lists the catalogue at mftp://${CATALOGUE_PATH} without fileCrc.`, CATALOGUE_RULES.metadata, 'PM: COMPONENT_METADATA, listing');
    sent.push('COMPONENT_METADATA', 'FILE_TRANSFER_PROTOCOL');
  } else {
    add('Messages to send', 'PAYLOAD_CATALOGUE_STATUS UNAVAILABLE with the definition manifest digest, revision 0, CRC 0, and payload and function counts 65535 (unknown). Then a Client cannot check that discovery is complete, and has no inventory lease.', RULES.announce, 'PM: PAYLOAD_CATALOGUE_STATUS after startup');
  }
  add('Messages to send', 'PAYLOAD_CATALOGUE_STATUS and the PAYLOAD_INFO of each function after startup, after each change, and when requested.', { text: 'Discovery', href: `${GP}#discovery` }, 'GP: PAYLOAD_CATALOGUE_STATUS and PAYLOAD_INFO after startup');
  const flagged = fns.map(({ name, t }) => `${name}: ${[...t.flags].join(', ') || 'no flags'}`);
  add('Messages to send', `PAYLOAD_INFO with the capability flags that each function must have: DISARM if it can report ARMED, DEACTIVATE if it can report ACTIVE or its activations can be stopped while they run, RESOURCE if it is multiple-use, and SELF_ACTIVATING and PROTECTIVE where they apply. Here: ${flagged.join('; ')}.`, { text: 'Stops', href: `${GP}#stops`, reading: DERIVED }, 'GP: PAYLOAD_INFO advertising the generic DISARM');
  add('Messages to send', 'PAYLOAD_STATE for each function when requested, when scheduled and when it changes, with a valid_for_msec that is not zero.', { text: 'Querying and Streaming Reports', href: `${GP}#querying-and-streaming-reports` }, 'GP: PAYLOAD_STATE, and PAYLOAD_RESOURCE, PAYLOAD_INHIBIT, and PAYLOAD_MEASUREMENT');
  add('Messages to send', 'In PAYLOAD_STATE: self_activation, and the change_source and requester of the latest lifecycle change of the function.', RULES.stateChange, 'GP: PAYLOAD_STATE.change_source and the requester');
  add('Messages to send', `PAYLOAD_STATE renewals from the reserve, at intervals of not more than half of its validity. Send them while a function is armed, active or in transition, is protective and does not protect, or can activate without a request, and for three validity periods after that${inhibits ? '. Renew each listed PAYLOAD_INHIBIT in the same way while its instance exists' : ''}.`, RULES.renewal, 'GP: Renewals of PAYLOAD_STATE');
  add('Messages to send', 'Answers to queries from the budget that the schedule does not use. MAV_RESULT_TEMPORARILY_REJECTED for a query if its replies do not fit in the reply window.', STREAM_RULES.overBudget, 'GP: One-shot replies from the budget');
  if (any('RESOURCE')) {
    add('Messages to send', 'PAYLOAD_RESOURCE for each function that advertises RESOURCE, when requested or scheduled and when it changes.', RULES.resourceChange);
    sent.push('PAYLOAD_RESOURCE');
  }
  if (any('INHIBIT')) {
    add('Messages to send', 'PAYLOAD_INHIBIT for each inhibition that a catalogue entry lists: at startup, when requested or scheduled, and when it changes.', INHIBIT_RULES.reported);
    add('Messages to send', 'PAYLOAD_INHIBIT.measurement_role when measurement_id is not zero.', { text: 'Incomplete Exchanges', href: `${GP}#incomplete-exchanges` }, 'GP: PAYLOAD_INHIBIT.measurement_role whenever');
    sent.push('PAYLOAD_INHIBIT');
  }
  if (any('MEASUREMENT')) {
    add('Messages to send', 'PAYLOAD_MEASUREMENT for each measurement that a catalogue entry lists, when requested or scheduled. Outside the schedule, only when its validity or health changes, and not more than one time in each half of its valid_for_msec.', INHIBIT_RULES.measurementChange);
    sent.push('PAYLOAD_MEASUREMENT');
  }
  add('Messages to send', 'PAYLOAD_OPERATION_STATUS in answer to each request and cancel, addressed to its packet source, with the current instance epoch. A PREEMPTED status also gives the cause and the requester of the stop.', RULES.operation, 'GP: PAYLOAD_OPERATION_STATUS in answer to requests and cancels');

  add('Processing order', 'Steps 1 to 3: ignore, with no status, a request for another component, a request with requester IDs that are different from its packet source, and a request with requester or session_id 0.', RULES.processingOrder, 'GP: PAYLOAD_OPERATION_REQUEST, classified and checked');
  add('Processing order', 'Step 4: answer a repeat under a recorded key from its record. Answer TEMPORARILY_REJECTED when the share of records for the requester is full.', RULES.repeat);
  add('Processing order', `Step 5: DENIED for a requester that is not authorised${m.authorisedSystems ? ` (here all systems except ${m.authorisedSystems.join(', ')})` : ''}. NOT_IN_CONTROL when operator control does not let it request the operation. The TDP defines authentication (step 2) and authorisation.`, RULES.notInControl);
  add('Processing order', 'Steps 6 to 12: reject each of these with its result: a malformed request, an unknown target, a stale instance_epoch, an expired request, a stale descriptor, an operation that is not advertised, and invalid profile input.', RULES.processingOrder);
  add('Processing order', 'Step 13: reject with WRONG_STATE, UNAVAILABLE, FAULT or INHIBITED when the condition of the function prevents the operation.', RULES.lifecycle);
  add('Processing order', 'Stops: do them without a record when there is no space. Never reject them with NOT_IN_CONTROL. Apply them to the current instance, unless the payload is known to be replaced after the named epoch. Reject them with EXPIRED only if you can show that their lifetime has ended. Never reject them at step 13.', RULES.stop);
  add('Processing order', 'Each instance epoch that ended during a run, kept in memory. Reject a stop that names it with STALE_INSTANCE, so that the stop does not operate other equipment.', RULES.replaced);
  if (m.sameEquipmentAcrossRestarts) add('Processing order', 'Each payload_id and function_id kept on the same equipment across restarts, so that a stop that names an epoch from before a restart still has an effect.', RULES.instanceChanges);
  else add('Processing order', 'After a restart, a stop that names an epoch from before the restart is rejected with STALE_INSTANCE, as for a replaced payload. To prevent this, keep each payload_id and function_id on the same equipment across restarts.', RULES.instanceChanges);
  add('Messages to handle', cancellable.length
    ? `PAYLOAD_OPERATION_CANCEL in the cancellation order. Answer within the declared time with CANCELLING, a final stage, or CANCEL_REFUSED for: ${cancellable.join('; ')}. Answer UNSUPPORTED for all other operations.`
    : `PAYLOAD_OPERATION_CANCEL, answered with UNSUPPORTED. No operation is declared cancellable ${catalogue ? 'in its catalogue or profiles' : 'without a catalogue'}.`, { text: 'Cancellation', href: `${GP}#cancellation` }, 'GP: PAYLOAD_OPERATION_CANCEL, in the order');
  if (profiles.length) add('Messages to handle', 'PROFILE requests: resolve the action or property through its payload-operation binding and profile version. Check its input as canonical JSON against its schema. Send its result or read value as canonical JSON of not more than 64 bytes, or OUTPUT_TOO_LARGE.', RULES.profileRequest);
  add('Messages to handle', 'MAV_CMD_REQUEST_MESSAGE and MAV_CMD_SET_MESSAGE_INTERVAL, with the selectors and results of the Command Results table.', { text: 'How to Implement the Payload Manager Interface', href: IMPLEMENT }, 'GP: MAV_CMD_REQUEST_MESSAGE and MAV_CMD_SET_MESSAGE_INTERVAL, with');
  if (project.operatorControl) {
    add('Messages to handle', 'CONTROL_STATUS from the system manager of its own system. Keep the latest until a newer one replaces it, and use it to reject requests from other systems with NOT_IN_CONTROL. Build with the development.xml that the release pins, because CONTROL_STATUS is not in common.xml.', RULES.systemControl, 'GP: CONTROL_STATUS, where the system uses');
    if (m.ownControl === false) add('Messages to handle', 'MAV_CMD_REQUEST_OPERATOR_CONTROL addressed to it, answered with UNSUPPORTED. It does not support control of its own component, so only the control of the system manager applies.', RULES.controlGranted);
    else {
      add('Messages to handle', 'MAV_CMD_REQUEST_OPERATOR_CONTROL addressed to it, because it supports control of its own component (optional). Grant the request, or do not grant it and send it to the station in control. Then publish its own CONTROL_STATUS without the system manager flag.', RULES.controlGranted);
      sent.push('CONTROL_STATUS', 'COMMAND_LONG');
    }
  }
  if (!catalogue) {
    add('Messages to handle', 'MAV_CMD_REQUEST_MESSAGE for COMPONENT_METADATA, answered with UNSUPPORTED. There is no catalogue to point to.', RULES.unsupported);
    add('MAVLink FTP', 'Not necessary. A Runtime-only Payload Manager publishes no catalogue and no metadata files, so there is nothing to transfer.', { text: 'Publishing the Catalogue', href: `${PM}#publishing-the-catalogue`, reading: RUNTIME_ONLY_FTP });
  } else {
    add('Messages to handle', 'MAV_CMD_REQUEST_MESSAGE for COMPONENT_METADATA and PAYLOAD_CATALOGUE_STATUS, and MAV_CMD_SET_MESSAGE_INTERVAL for PAYLOAD_CATALOGUE_STATUS.', CATALOGUE_RULES.metadata, 'PM: MAV_CMD_REQUEST_MESSAGE for COMPONENT_METADATA and');
    const served = profiles.map((d) => `${profilePath(d)} (${fileBytes(d).length} bytes)`);
    add('MAVLink FTP', `Necessary: a MAVLink FTP server on this component that supports file reads with OpenFileRO, ReadFile and TerminateSession. A Client reads these files from it: the general metadata file (${generalMetadata(!!events.length).length} bytes), the catalogue (${catalogue.length} bytes)${served.length ? `, each capability profile that the catalogue references by SHA-256 (${served.join(', ')})` : ''}${events.length ? `, the events metadata file (${eventsFile} bytes)` : ''}.`, FTP_RULES.transfer);
    add('Storage', `The catalogue file: ${catalogue.length} bytes at startup, uncompressed JSON. Replace it as one complete file at each change. A Client accepts not more than 1 MiB.`, CATALOGUE_RULES.change, 'PM: The catalogue, published');
    if (served.length) add('Storage', `Each capability profile as its exact published bytes: ${served.join(', ')}.`, CATALOGUE_RULES.profile, 'PM: Each capability profile as its exact');
  }

  if (events.length) {
    const ids = eventIds(m.componentId, m.payloads);
    const each = [...new Map(events.map(({ doc, ev }) => [eventKey(doc, ev), { ev, id: ids.get(eventKey(doc, ev)) }])).values()];
    add('Messages to send', `EVENT for each profile event bound to the events service, with the ID that its eventScope gives. Its first three arguments are payload_id, function_id and instance_epoch: ${each.map(({ ev, id }) => `${ev.eventId} (ID ${id})`).join(', ')}. CURRENT_EVENT_SEQUENCE every ${CURRENT_SEQUENCE_MS / 1000} s, with the reset flag after a restart.`, EVENT_RULES.event, 'GP: EVENT for each bound event');
    const over = each.filter(({ ev }) => eventDataBytes(ev) > TOOLING_DATA_BYTES);
    add('Messages to send', `Event data within the ${TOOLING_DATA_BYTES} bytes after the identity arguments, so that each event works with the usual tools: ${each.map(({ ev }) => `${ev.eventId}: ${eventDataBytes(ev)} bytes`).join(', ')}.${over.length ? ` More than ${TOOLING_DATA_BYTES}: ${over.map(({ ev }) => ev.eventId).join(', ')}. The default limit of libevents rejects these events.` : ''}`, EVENT_RULES.data);
    add('Messages to handle', 'REQUEST_EVENT: send each requested EVENT again without changes, or RESPONSE_EVENT_ERROR for an event that is not kept now.', EVENT_RULES.resend, 'GP: REQUEST_EVENT, answered with EVENT');
    add('Storage', `The events metadata file: ${eventsFile} bytes at mftp://${EVENTS_PATH}. The general metadata lists it as COMP_METADATA_TYPE_EVENTS without fileCrc. It defines each bound event under its eventScope ID.`, EVENT_RULES.metadata, 'PM: The events metadata, listed');
    add('Storage', 'Each EVENT sent after startup, to send again when REQUEST_EVENT requests it. The sender sets how many events to keep.', EVENT_RULES.resend);
    sent.push('EVENT', 'CURRENT_EVENT_SEQUENCE', 'RESPONSE_EVENT_ERROR');
  }

  add('Services', 'A TIMESYNC responder: answer TIMESYNC from your monotonic clock. This is the clock that you use to evaluate INSTANCE_MONOTONIC requests and cancels, for all time bases of your reports.',
    { text: 'Clock Estimates', href: `${GP}#clock-estimates`, ...(m.clock === 'trusted-utc' && { reading: TIMESYNC_TRUSTED_UTC }) }, 'GP: TIMESYNC, answered from the clock');
  add('Services', 'A solicited PAYLOAD_CATALOGUE_STATUS sent within 1000 ms of the request, addressed to the requester.', RULES.catalogueStatus);

  add('Storage', 'The record of each stop, kept until its instance epoch ends. Keep the record of a stop under instance epoch 0 until the Payload Manager restarts. The specification sets no limit on the count.', RULES.repeat);
  add('Storage', 'All other request records. Keep each record until after the later of its request_time_usec and its final status. Divide a store of limited size into one part for each requester. The application sets the size.', RULES.repeat);

  // Link budget (M3): factual frame lengths, and the reserve the renewals need at the simulator's numbers.
  const bps = project.connector.bitsPerSecond ?? DEFAULT_BPS;
  const capacity = bps / BITS_PER_BYTE;
  const nums = { text: 'Querying and Streaming Reports', href: `${GP}#querying-and-streaming-reports`, reading: NUMBERS };
  add('Link budget', `The longest frame of each message that it sends, unsigned / signed: ${[...new Set(sent)].map((n) => `${n} ${frameBytes(n).unsigned} / ${frameBytes(n).signed} bytes`).join(', ')}.`, nums);
  const reserve = fns.length * frameBytes('PAYLOAD_STATE').unsigned * 1000 / RENEW_MS + inhibits * frameBytes('PAYLOAD_INHIBIT').unsigned * 1000 / INHIBIT_RENEW_MS;
  const signedReserve = fns.length * frameBytes('PAYLOAD_STATE').signed * 1000 / RENEW_MS + inhibits * frameBytes('PAYLOAD_INHIBIT').signed * 1000 / INHIBIT_RENEW_MS;
  add('Link budget', `A reserve for all renewals at the same time: ${fns.length} PAYLOAD_STATE every ${RENEW_MS / 1000} s (validity ${VALID_MS / 1000} s)${inhibits ? ` and ${inhibits} PAYLOAD_INHIBIT every ${INHIBIT_RENEW_MS / 1000} s (validity ${INHIBIT_VALID_MS / 1000} s)` : ''}: ${Math.round(reserve)} bytes/s unsigned, ${Math.round(signedReserve)} signed. At ${bps} bit/s (${capacity} bytes/s), this is ${pct(reserve / capacity)} of the link. In the simulator, the periodic budget for stream rules is half of the link, ${capacity / 2} bytes/s, and the reserve is the other half.`, nums, 'GP: Renewals of PAYLOAD_STATE');
  if (catalogue) {
    const files = [catalogue.length, generalMetadata(!!events.length).length, ...profiles.map((d) => fileBytes(d).length), ...(events.length ? [eventsFile] : [])];
    const frames = files.reduce((n, b) => n + Math.ceil(b / FTP_DATA_BYTES) + 3, 0); // open, reads, end of file, terminate
    const seconds = frames * (frameBytes('FILE_TRANSFER_PROTOCOL').unsigned * 2) * BITS_PER_BYTE / bps;
    add('Link budget', `The download of all metadata files (${files.reduce((a, b) => a + b, 0)} bytes in ${files.length} files, ${FTP_DATA_BYTES} bytes for each FTP frame) takes approximately ${seconds.toFixed(1)} s at ${bps} bit/s with no other traffic on the link, and ${(seconds * bps / 1200).toFixed(0)} s at 1200 bit/s.`, { ...FTP_RULES.transfer, reading: NUMBERS });
  }

  // A Runtime-only Payload Manager declares no cancellable generic operation, and a catalogue only those in genericOperations (GP #cancellation).
  for (const { name, t, generic } of fns) {
    const ops = (['ARM', 'ACTIVATE'] as const).filter((op) => t.flags.has(op) && !(generic as any)[op.toLowerCase()]?.cancellable);
    if (!ops.length) continue;
    const enders = ops.map((op) => (op === 'ARM' ? 'DISARM' : 'DEACTIVATE')).filter((e) => t.flags.has(e));
    const it = ops.length > 1 ? 'them' : 'it';
    const how = !enders.length ? `The function advertises no stop for ${it}`
      : enders.every((e) => stopOf(e, t)) ? `Only ${enders.join(' and ')} can stop ${it}`
      : `Only ${enders.join(' and ')} can end ${it}. These are not stops, because the function is PROTECTIVE`;
    add('Cancellation', `${name}: ${ops.join(' and ')} cannot be cancelled. ${how}.`, { text: 'Cancellation', href: `${GP}#cancellation` });
  }
  return out;
}

const pct = (x: number) => `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`;

/** What the aircraft side of the Connector must do: the Router (the autopilot) and the vehicle's system manager. */
function aircraftRequirements(project: Project): Requirement[] {
  const out: Requirement[] = [];
  const add = (text: string, rule: Rule) => out.push({ manager: AIRCRAFT, group: 'Aircraft must', text, rule });
  const r = project.router;
  const preset = r?.preset && (presets as Presets).routers.find((p) => p.id === r.preset && p.router.behaviour === r.behaviour);
  if (!r) add('This Project has a direct link, with nothing between the Clients and the Payload Managers. A real aircraft routes the link. Select a Router to see the requirements for it.', RULES.routing);
  else if (r.behaviour === 'drop-undecodable') add(`${preset ? preset.name : 'This Router'} drops all PAYLOAD_* frames. For this reason, the payload service does not operate through it. Build the router with the dialect, or set it to forward frames that it cannot decode.${preset && preset.source ? ` ${preset.source.parameter}` : ''}`, RULES.routerDrop);
  else add(`${preset ? `${preset.name}: ` : ''}${r.behaviour === 'route-by-target' ? 'route each message by its target. Build it with the dialect.' : 'forward each frame that it cannot decode as a broadcast.'}${preset && preset.source ? ` Parameter: ${preset.source.parameter}` : ''}`, r.behaviour === 'route-by-target' ? RULES.routing : RULES.routerBroadcast);
  if (preset && preset.source) add(`Signed links: ${preset.source.signedLinks}`, { text: 'Link Security', href: `${GP}#link-security` });
  if (project.operatorControl) {
    add(`As the system manager, send CONTROL_STATUS (development.xml) with GCS_CONTROL_STATUS_FLAGS_SYSTEM_MANAGER${preset && preset.source ? `. ${preset.source.controlStatus}` : ''}`, RULES.systemControl);
    if (r && r.behaviour !== 'route-by-target') add('Pass CONTROL_STATUS. A router that is not built with development.xml also cannot decode it.', RULES.systemControl);
  }
  if (project.payloadManagers.some((m) => m.payloads.some((p) => p.functions.some((f) => f.capabilityFlags.includes('PAYLOAD_CAPABILITY_FLAGS_PROTECTIVE'))))) {
    add('Send EXTENDED_SYS_STATE with landed_state. Clients use it to show a protective function.', { text: 'How to Implement the Client Interface', href: `${GP}#how-to-implement-the-client-interface` });
  }
  return out;
}

/** The requirements as Markdown, to cite from a TDP: one section per party, each item with its rule and any reading. */
export function requirementsMarkdown(project: Project, result: { requirements: Requirement[]; tiers: Record<string, Tier> }): string {
  const name = (id: string) => (id === AIRCRAFT ? 'Aircraft side of the Connector' : `${project.payloadManagers.find((m) => m.id === id)?.name ?? id} (${result.tiers[id]})`);
  const lines = [`# Requirements: ${project.name}`, ''];
  for (const id of [...new Set(result.requirements.map((r) => r.manager))]) {
    lines.push(`## ${name(id)}`, '');
    for (const r of result.requirements.filter((r) => r.manager === id)) {
      lines.push(`- **${r.group}.** ${r.text} ([${r.rule.text}](${r.rule.href}))${r.rule.reading ? `\n  - ${r.rule.reading}` : ''}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
