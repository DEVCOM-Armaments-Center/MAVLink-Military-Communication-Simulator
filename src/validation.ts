// What the engine checks before simulating a Project, and what the configured payload must
// implement. Refusals: the configurations the specification forbids, each with its rule.
// Requirements: messages, behaviours, services and storage, each with its rule; factual costs
// only, never a RAM estimate.
import { CATALOGUE_PATH, CATALOGUE_RULES, catalogueDocument, catalogueRefusals, fileBytes, generalMetadata } from './catalogue.ts';
import { CURRENT_SEQUENCE_MS, EVENTS_PATH, EVENT_RULES, TOOLING_DATA_BYTES, boundEvents, eventDataBytes, eventIds, eventKey, eventRefusals, eventsMetadata } from './events.ts';
import { AUTOPILOT } from './control.ts';
import { FTP_RULES } from './ftp.ts';
import { canReportActive, canReportArmed, stopOf, traitsOf } from './lifecycle.ts';
import type { PayloadManagerDecl, Project } from './project.ts';
import { profilePath } from './profiles.ts';
import { type Rule, RULES } from './rules.ts';

const GP = 'https://mavlink-m.dronecode.org/en/services/generic_payload.html';
const PM = 'https://mavlink-m.dronecode.org/en/services/payload_metadata.html';

// "Can report ARMED / ACTIVE" is not on the wire; lifecycle.ts derives it from the flags and the pattern.
const DERIVED = 'The simulator’s reading of a point the specification does not settle: whether a function can report ARMED or ACTIVE is not on the wire. Here a function can report ARMED when it advertises ARM or DISARM, and ACTIVE when its activation pattern is CONTINUOUS.';

export const VALIDATION_RULES = {
  disarm: { text: 'A function that can report ARMED advertises the generic DISARM.', href: `${GP}#stops`, reading: DERIVED },
  deactivate: { text: 'A function that can report ACTIVE advertises the generic DEACTIVATE.', href: `${GP}#stops`, reading: DERIVED },
  resource: { text: 'A multiple-use function advertises RESOURCE.', href: `${GP}#operations` },
  catalogue: {
    text: 'A function’s inhibition and measurement records are listed in its catalogue entry.', href: `${PM}#binding-entries-to-functions`,
    reading: 'The simulator’s reading: the specification treats a missing catalogue as a degraded state (the inventory is unknown), not as an invalid configuration. Here a Runtime-only Payload Manager cannot advertise INHIBIT or MEASUREMENT.',
  },
  clientIdentity: { text: 'A status is matched to its request by the requester’s system and component ID, so Clients that share one identity cannot tell their requests apart and must use distinct MAVLink component identities.', href: 'https://mavlink-m.dronecode.org/en/messages/military.html#PAYLOAD_OPERATION_STATUS' },
  componentIdentity: { text: 'Each Payload Manager owns its own namespace under its MAVLink system and component ID, and a router delivers a message to the component its target names, so no two components may share an identity.', href: `${GP}#several-payload-managers-and-several-payloads` },
} satisfies Record<string, Rule>;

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
    if (t.pattern === 'MULTIPLE' && !t.flags.has('RESOURCE')) out.push({ text: `${name} is MULTIPLE but does not advertise RESOURCE.`, rule: VALIDATION_RULES.resource, at });
    // engine.ts adds a catalogue for INHIBIT and MEASUREMENT first, so a Runtime-only Payload Manager never advertises them.
    for (const flag of ['INHIBIT', 'MEASUREMENT']) {
      if (t.flags.has(flag) && !m.catalogue) out.push({ text: `${name} advertises ${flag}, which needs a catalogue; a Runtime-only Payload Manager has none.`, rule: VALIDATION_RULES.catalogue, at });
    }
  })));
  const of = (refuse: typeof catalogueRefusals) => project.payloadManagers.flatMap((m, i) => refuse(m).map((r) => ({ ...r, at: `/payloadManagers/${i}` })));
  return [...out, ...of(catalogueRefusals), ...of(eventRefusals)];
}

export type Tier = 'Runtime-only Payload Manager' | 'Catalogue Payload Manager';
export type RequirementGroup = 'Messages to send' | 'Messages to handle' | 'MAVLink FTP' | 'Services' | 'Storage' | 'Cancellation';
export interface Requirement {
  manager: string;
  group: RequirementGroup;
  text: string;
  rule: Rule;
}

const IMPLEMENT = `${GP}#how-to-implement-the-payload-manager-interface`;
const RUNTIME_ONLY_FTP =
  'The simulator’s reading: the specification has no rule for a Payload Manager without a catalogue. It hosts the catalogue ' +
  '“preferably on the vehicle over MAVLink FTP”; a Runtime-only Payload Manager publishes no catalogue and no metadata files, so it runs no MAVLink FTP server.';

/** Each manager's tier: a catalogue section makes it a Catalogue Payload Manager. */
export const tiers = (project: Project): Record<string, Tier> =>
  Object.fromEntries(project.payloadManagers.map((m) => [m.id, m.catalogue ? 'Catalogue Payload Manager' : 'Runtime-only Payload Manager']));

export function requirements(project: Project): Requirement[] {
  return project.payloadManagers.flatMap((m) => managerRequirements(m));
}

function managerRequirements(m: PayloadManagerDecl): Requirement[] {
  const out: Requirement[] = [];
  const add = (group: RequirementGroup, text: string, rule: Rule) => out.push({ manager: m.id, group, text, rule });
  const fns = m.payloads.flatMap((p) => p.functions.map((f) => ({
    name: `${p.label}: ${f.label}`, t: traitsOf(f.capabilityFlags, f.activationPattern), f,
    generic: m.catalogue?.payloads?.find((e: any) => e.payloadId === p.payloadId)?.functions?.find((e: any) => e.functionId === f.functionId)?.genericOperations ?? {},
  })));
  const profiles = fns.flatMap(({ f }) => f.profiles ?? []);
  // Cancellable as declared: profile actions in their profile, generic operations in genericOperations.
  const cancellable = fns.flatMap(({ name, f, generic }) => [
    ...(f.profiles ?? []).flatMap((d) => (d.actions ?? []).filter((a: any) => a.cancellable).map((a: any) => `${name} ${a.name} (${a.cancelResponseMsec} ms)`)),
    ...Object.entries(generic).filter(([, g]: [string, any]) => g.cancellable).map(([op, g]: [string, any]) => `${name} ${op} (${g.cancelResponseMsec} ms)`),
  ]);
  const any = (flag: string) => fns.some((f) => f.t.flags.has(flag));
  const events = boundEvents(m.payloads);
  const eventsFile = fileBytes(eventsMetadata(m.componentId, m.payloads)).length;

  const catalogue = m.catalogue && fileBytes(catalogueDocument(m, m.payloads, 1));
  if (catalogue) {
    add('Messages to send', 'PAYLOAD_CATALOGUE_STATUS AVAILABLE with the catalogue’s revision, CRC and payload and function counts, the revision increased and the file replaced at each change.', CATALOGUE_RULES.status);
    add('Messages to send', `COMPONENT_METADATA with the URI and CRC of the general metadata file, which lists the catalogue at mftp://${CATALOGUE_PATH} without fileCrc.`, CATALOGUE_RULES.metadata);
  }
  add('Messages to send', 'PAYLOAD_CATALOGUE_STATUS and every function’s PAYLOAD_INFO after startup, after every change, and when requested.', { text: 'Discovery', href: `${GP}#discovery` });
  add('Messages to send', 'PAYLOAD_STATE for every function when requested or scheduled and when it changes, with its change source, requester and self_activation, and a nonzero valid_for_msec.', { text: 'Querying and Streaming Reports', href: `${GP}#querying-and-streaming-reports` });
  add('Messages to send', 'PAYLOAD_STATE renewals from the reserve, at intervals of at most half its validity, while a function is armed, active or changing and for a time after it leaves that condition.', { text: 'Report Renewal and Display', href: `${GP}#report-renewal-and-display` });
  if (any('RESOURCE')) add('Messages to send', 'PAYLOAD_RESOURCE for each function that advertises RESOURCE, when requested or scheduled and when it changes.', { text: 'Querying and Streaming Reports', href: `${GP}#querying-and-streaming-reports` });
  add('Messages to send', 'PAYLOAD_OPERATION_STATUS answering each request and cancel, addressed to its packet source, with the cause and the stop’s requester in a PREEMPTED status and the current instance epoch.', { text: 'Operations', href: `${GP}#operations` });
  add('Messages to handle', 'PAYLOAD_OPERATION_REQUEST, checked in the processing order.', { text: 'Processing Order', href: `${GP}#processing-order` });
  add('Messages to handle', cancellable.length
    ? `PAYLOAD_OPERATION_CANCEL in the cancellation order, answering within the declared bound with CANCELLING, a final stage, or CANCEL_REFUSED for: ${cancellable.join('; ')}. Anything else is answered UNSUPPORTED.`
    : `PAYLOAD_OPERATION_CANCEL, answered UNSUPPORTED: nothing is declared cancellable ${catalogue ? 'in its catalogue or profiles' : 'without a catalogue'}.`, { text: 'Cancellation', href: `${GP}#cancellation` });
  if (profiles.length) add('Messages to handle', 'PROFILE requests: the action or property resolved through its payload-operation binding and profile version, its input checked as canonical JSON against its schema, and its result or read value sent as canonical JSON of at most 64 bytes, or OUTPUT_TOO_LARGE.', { text: 'Processing Order', href: `${GP}#processing-order` });
  add('Messages to handle', 'MAV_CMD_REQUEST_MESSAGE and MAV_CMD_SET_MESSAGE_INTERVAL, with the selectors and results of the Command Results table.', { text: 'How to Implement the Payload Manager Interface', href: IMPLEMENT });
  if (!catalogue) {
    add('Messages to handle', 'MAV_CMD_REQUEST_MESSAGE for COMPONENT_METADATA, answered UNSUPPORTED: there is no catalogue to point to.', RULES.unsupported);
    add('MAVLink FTP', 'Not needed: a Runtime-only Payload Manager publishes no catalogue and no metadata files, so there is nothing to transfer.', { text: 'Publishing the Catalogue', href: `${PM}#publishing-the-catalogue`, reading: RUNTIME_ONLY_FTP });
  } else {
    add('Messages to handle', 'MAV_CMD_REQUEST_MESSAGE for COMPONENT_METADATA, answered ACCEPTED and then with COMPONENT_METADATA.', CATALOGUE_RULES.metadata);
    const served = profiles.map((d) => `${profilePath(d)} (${fileBytes(d).length} bytes)`);
    add('MAVLink FTP', `Needed: a MAVLink FTP server on this component, reading files with OpenFileRO, ReadFile and TerminateSession, because a Client reads the general metadata file (${generalMetadata(!!events.length).length} bytes) and the catalogue (${catalogue.length} bytes) from it${served.length ? `, and each capability profile the catalogue references by SHA-256: ${served.join(', ')}` : ''}${events.length ? `, and the events metadata file (${eventsFile} bytes)` : ''}.`, FTP_RULES.transfer);
    add('Storage', `The catalogue file: ${catalogue.length} bytes at startup, uncompressed JSON, replaced as one complete file at each change. A Client accepts at most 1 MiB.`, { text: 'Retrieving the Catalogue and Profiles', href: `${PM}#retrieving-the-catalogue-and-profiles` });
  }

  if (events.length) {
    const ids = eventIds(m.componentId, m.payloads);
    const each = [...new Map(events.map(({ doc, ev }) => [eventKey(doc, ev), { ev, id: ids.get(eventKey(doc, ev)) }])).values()];
    add('Messages to send', `EVENT for each profile event bound to the events service, with the ID its eventScope gives and payload_id, function_id and instance_epoch as its first three arguments: ${each.map(({ ev, id }) => `${ev.eventId} (ID ${id})`).join(', ')}. CURRENT_EVENT_SEQUENCE every ${CURRENT_SEQUENCE_MS / 1000} s, with the reset flag after a restart.`, EVENT_RULES.event);
    const over = each.filter(({ ev }) => eventDataBytes(ev) > TOOLING_DATA_BYTES);
    add('Messages to send', `Event data within the ${TOOLING_DATA_BYTES} bytes left after the identity arguments, so that each event works with the usual tooling: ${each.map(({ ev }) => `${ev.eventId}: ${eventDataBytes(ev)} bytes`).join(', ')}.${over.length ? ` Over ${TOOLING_DATA_BYTES}: ${over.map(({ ev }) => ev.eventId).join(', ')}, which libevents' default limit rejects.` : ''}`, EVENT_RULES.data);
    add('Messages to handle', 'REQUEST_EVENT, answered with each requested EVENT sent again unchanged, or RESPONSE_EVENT_ERROR for one no longer kept.', EVENT_RULES.resend);
    add('Storage', `The events metadata file: ${eventsFile} bytes at mftp://${EVENTS_PATH}, listed as COMP_METADATA_TYPE_EVENTS in the general metadata without fileCrc, defining each bound event under its eventScope ID.`, EVENT_RULES.metadata);
    add('Storage', 'Every EVENT sent since startup, to send again when REQUEST_EVENT asks; how many to keep is the sender’s choice.', EVENT_RULES.resend);
  }

  // A trusted-UTC manager here evaluates no INSTANCE_MONOTONIC request, so it has no TIMESYNC to answer (clock.ts).
  if (m.clock !== 'trusted-utc') add('Services', 'A TIMESYNC responder: answer TIMESYNC from your monotonic clock, the one on which you evaluate INSTANCE_MONOTONIC requests and cancels.', { text: 'Clock Estimates', href: `${GP}#clock-estimates` });
  add('Services', 'A solicited PAYLOAD_CATALOGUE_STATUS sent within 1000 ms of the request, addressed to the requester.', { text: 'Publishing the Catalogue', href: `${PM}#publishing-the-catalogue` });

  add('Storage', 'The record of every stop, kept until its instance epoch ends; a stop recorded under instance epoch 0 is kept until the Payload Manager restarts. The specification sets no bound on the count.', { text: 'Repeated Requests and Records', href: `${GP}#repeated-requests-and-records` });
  add('Storage', 'Every instance epoch retired during a run, remembered so that a stop naming it is still recognised.', { text: 'Stops', href: `${GP}#stops` });
  add('Storage', 'Every other request record, kept until after the later of its request_time_usec and its final status, in per-requester shares of a bounded store; the size is the application’s choice.', { text: 'Repeated Requests and Records', href: `${GP}#repeated-requests-and-records` });
  add('Storage', 'A reserve of link budget sized for every renewal at the largest inventory.', { text: 'Querying and Streaming Reports', href: `${GP}#querying-and-streaming-reports` });

  // A Runtime-only Payload Manager declares no cancellable generic operation, and a catalogue only those in genericOperations (GP #cancellation).
  for (const { name, t, generic } of fns) {
    const ops = (['ARM', 'ACTIVATE'] as const).filter((op) => t.flags.has(op) && !(generic as any)[op.toLowerCase()]?.cancellable);
    if (!ops.length) continue;
    const enders = ops.map((op) => (op === 'ARM' ? 'DISARM' : 'DEACTIVATE')).filter((e) => t.flags.has(e));
    const how = !enders.length ? 'and the function advertises no stop for it'
      : enders.every((e) => stopOf(e, t)) ? `only stopped with ${enders.join(' and ')}`
      : `only ended with ${enders.join(' and ')}, which are not stops: the function is PROTECTIVE`;
    add('Cancellation', `${name}: ${ops.join(' and ')} cannot be cancelled, ${how}.`, { text: 'Cancellation', href: `${GP}#cancellation` });
  }
  return out;
}
