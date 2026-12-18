// The Payload Manager's fixed protocol behaviour. A Project only declares what it presents;
// a manager with a catalogue section is a Catalogue Payload Manager (catalogue.ts, ftp.ts),
// any other a Runtime-only Payload Manager. The rules live in their own modules:
// processing.ts (processing order), records.ts (request records and repeats), lifecycle.ts
// (lifecycle rules), operations.ts (step 13, stops, the Device's answers), device.ts (Device).
import { CATALOGUE_PATH, CATALOGUE_RULES, GENERAL_PATH, catalogueDocument, crc32, fileBytes, functionEntry, generalMetadata } from './catalogue.ts';
import { REPORT_UNCERTAINTY_USEC, TOLERANCE_MS, managerClock } from './clock.ts';
import { CONTROL_STATUS_MS, type Control, readStatus, statusFields } from './control.ts';
import { type Fields, endpoint, enumValue, named, values } from './codec.ts';
import type { Io, Party } from './engine.ts';
import { type State, type Traits, keptCurrent, protectiveOf, selfActivation, traitsOf } from './lifecycle.ts';
import { mavlink20 } from './mavlink.ts';
import { type Ending, type Op, functionOperations } from './operations.ts';
import { type Arg, CURRENT_SEQUENCE_MS, EVENTS_PATH, EVENT_RULES, IDENTITY, boundEvents, dataArgs, eventIds, eventKey, eventsMetadata, packArgs } from './events.ts';
import { ftpServer } from './ftp.ts';
import { INHIBIT_RENEW_MS, INHIBIT_RULES, INHIBIT_VALID_MS, MEASUREMENT_VALID_MS, prevents } from './inhibitions.ts';
import { processRequest } from './processing.ts';
import { exclusiveGroups, memberKey, profileKey, profilePath, utf8 } from './profiles.ts';
import type { DeviceBehaviour, InventoryChange, PayloadDecl, PayloadManagerDecl } from './project.ts';
import { type RequestRecord, records as recordStore } from './records.ts';
import { MANIFEST_SHA256 } from './release.ts';
import { type Rule, RULES } from './rules.ts';
import { streams } from './streams.ts';

const STARTUP_MS = 50; // the device's own boot time before its first frame
const UNKNOWN_COUNT = 0xffff;
const UINT32_MAX = 0xffffffff;
/** PAYLOAD_STATE validity, and its renewal at intervals of at most half of it, as GP's Non-Safe State Kept Current draws them. */
export const VALID_MS = 3000;
export const RENEW_MS = 1000;

const short = (prefix: string, name: string) => name.slice(prefix.length);
const CANCEL_RULE: Rule = {
  text: 'A cancel is checked in its own order: an operation that has finished is answered with its recorded outcome, and one that is not cancellable, or that the device cannot stop now, with its current stage and the refusal; otherwise CANCELLING, then CANCELLED.',
  href: 'https://mavlink-m.dronecode.org/en/services/generic_payload.html#cancellation',
};

/** `staleProfiles`: profiles (profileId/profileVersion) this manager serves with bytes that do not match the catalogue's digest. */
export function payloadManager(decl: PayloadManagerDecl, behaviours: DeviceBehaviour[] = [], staleProfiles: string[] = []): Party {
  let managerEpoch = 1n; // first power-on; each restart takes the next
  let reportSequence = 0;
  /** Restarting: silent, and deaf to requests, until it announces itself again. */
  let down = false;
  let io: Io; // the manager's own Io, from start()
  const clk = managerClock(decl.clock); // a restart starts a monotonic clock again
  const clock = () => ({ observation_time_usec: clk.usec(io.now), time_basis: clk.basis });
  const ids = { original_system_id: decl.systemId, original_component_id: decl.componentId };

  const heartbeat = () => {
    if (!down) io.send('HEARTBEAT', {
      // GP gives no HEARTBEAT type for a Payload Manager; the simulator uses ONBOARD_CONTROLLER.
      type: mavlink20.MAV_TYPE_ONBOARD_CONTROLLER, autopilot: mavlink20.MAV_AUTOPILOT_INVALID,
      system_status: mavlink20.MAV_STATE_ACTIVE,
    }, RULES.heartbeat);
    io.after(1000, heartbeat);
  };

  // The current inventory, and its catalogue: republished as a complete file, under a new revision, at each change.
  const payloads: PayloadDecl[] = structuredClone(decl.payloads);
  let revision = 1;
  let catalogue = new Uint8Array();
  let published: any; // the catalogue as now published
  const publish = () => {
    if (decl.catalogue) catalogue = fileBytes(published = catalogueDocument(decl, payloads, revision, managerEpoch, (id) => epochs.get(id)!, descriptorOf));
  };
  // A manager whose declared functions bind profile events lists, serves and sends them (events.ts).
  // shortcut: an attached payload's events are served and sent, but only a manager that declared some at startup lists the file.
  const hasEvents = boundEvents(decl.payloads).length > 0;
  const general = generalMetadata(hasEvents);
  // Each current function's capability profiles, served as the exact bytes the catalogue's digest covers.
  const profileFiles = () => Object.fromEntries(payloads.flatMap((p) => p.functions.flatMap((f) => f.profiles ?? []))
    .map((doc) => [profilePath(doc), staleProfiles.includes(profileKey(doc as any)) ? new Uint8Array([...fileBytes(doc), 0x0a]) : fileBytes(doc)]));
  const ftp = ftpServer({ system: decl.systemId, component: decl.componentId }, () => ({
    [GENERAL_PATH]: general, [CATALOGUE_PATH]: catalogue, ...profileFiles(), ...(hasEvents && { [EVENTS_PATH]: fileBytes(eventsMetadata(decl.componentId, payloads)) }),
  }));

  // The Events interface: one sequence for the component, restarted with the reporting process, and every event since kept for REQUEST_EVENT.
  let eventSeq = 0;
  let bootMs = 0;
  let reset = true;
  const sentEvents = new Map<number, Fields>();
  const currentSequence = () => {
    if (down) return;
    io.send('CURRENT_EVENT_SEQUENCE', { sequence: (eventSeq - 1) & 0xffff, flags: reset ? mavlink20.MAV_EVENT_CURRENT_SEQUENCE_FLAGS_RESET : 0 }, EVENT_RULES.sequence);
    reset = false;
  };
  const sequenceLoop = () => {
    currentSequence();
    io.after(CURRENT_SEQUENCE_MS, sequenceLoop);
  };
  /** A profile event the Device triggered, sent as EVENT when a bound profile binds it to the events service. */
  const sendEvent = (fn: Fn, pe: { eventId: string; data?: Record<string, number> }) => {
    const doc = (fn.f.profiles ?? []).find((d) => d.events?.some((e: any) => e.eventId === pe.eventId && e.binding?.service === 'events'));
    if (!doc || down) return; // shortcut: an event no profile binds to events has no way to the Client
    const ev = doc.events.find((e: any) => e.eventId === pe.eventId);
    const fields: Fields = {
      destination_component: 0, destination_system: 0, id: eventIds(decl.componentId, payloads).get(eventKey(doc, ev))!,
      event_time_boot_ms: Math.round(io.now - bootMs), sequence: eventSeq, log_levels: 0x66, // info, internally and externally
      arguments: packArgs([...IDENTITY, ...dataArgs(ev)] as Arg[], { ...pe.data, payload_id: fn.p.payloadId, function_id: fn.f.functionId, instance_epoch: epochs.get(fn.p.payloadId) }),
    };
    sentEvents.set(eventSeq, fields);
    eventSeq = (eventSeq + 1) & 0xffff;
    io.send('EVENT', fields, EVENT_RULES.event);
  };
  /** REQUEST_EVENT: each requested event sent again unchanged, or RESPONSE_EVENT_ERROR for one not kept. */
  const requestEvent = (m: any) => {
    if (m.target_system !== decl.systemId || m.target_component !== decl.componentId) return;
    // shortcut: at most 32 sequences per request; a Client asks again for the rest.
    const count = Math.min(((m.last_sequence - m.first_sequence) & 0xffff) + 1, 32);
    for (let n = 0, seq = m.first_sequence; n < count; n++, seq = (seq + 1) & 0xffff) {
      const kept = sentEvents.get(seq);
      if (kept) io.send('EVENT', kept, EVENT_RULES.resend);
      else io.send('RESPONSE_EVENT_ERROR', {
        target_system: m._header.srcSystem, target_component: m._header.srcComponent, sequence: seq,
        sequence_oldest_available: sentEvents.keys().next().value ?? eventSeq, reason: mavlink20.MAV_EVENT_ERROR_REASON_UNAVAILABLE,
      }, EVENT_RULES.resend);
    }
  };

  /** Unsolicited when `answer` is absent: then broadcast with zero correlation fields. */
  const catalogueStatus = (rule: Rule, answer: Record<string, number> = {}) =>
    io.send('PAYLOAD_CATALOGUE_STATUS', {
      ...clock(), manager_epoch: managerEpoch, report_sequence: ++reportSequence, definition_manifest_sha256: hexBytes(MANIFEST_SHA256),
      ...(decl.catalogue ? {
        catalogue_state: mavlink20.PAYLOAD_CATALOGUE_STATE_AVAILABLE, catalogue_revision: revision, catalogue_file_crc: crc32(catalogue),
        payload_count: payloads.length, function_count: payloads.reduce((n, p) => n + p.functions.length, 0),
      } : {
        catalogue_state: mavlink20.PAYLOAD_CATALOGUE_STATE_UNAVAILABLE, catalogue_revision: 0, catalogue_file_crc: 0, payload_count: UNKNOWN_COUNT, function_count: UNKNOWN_COUNT,
      }),
      ...ids, ...answer,
    }, decl.catalogue && (rule === RULES.announce || rule === RULES.catalogueStatus) ? CATALOGUE_RULES.status : rule);

  // Each payload's instance epoch. Every new one, after a hot-swap or a restart, is greater than every earlier one.
  const epochs = new Map(decl.payloads.map((p) => [p.payloadId, 1n]));
  let lastEpoch = 1n;
  /** Epochs retired by a hot-swap since the last restart, as `payload/epoch`. */
  const retired = new Set<string>();
  let restarted = false;
  /** Whether the payload is known replaced since `epoch` (GP #stops, step 8 for a generic stop). */
  const replacedSince = (payloadId: number, epoch: bigint) =>
    epoch !== 0n && epoch !== epochs.get(payloadId) && (retired.has(`${payloadId}/${epoch}`) || (restarted && !decl.sameEquipmentAcrossRestarts));
  /** Each function's descriptor_revision, by `payload/function`; 1 until a redescription raises it. */
  const descriptors = new Map<string, number>();
  const descriptorOf = (payloadId: number, functionId: number) => descriptors.get(`${payloadId}/${functionId}`) ?? 1;
  const records = recordStore(clk);
  publish();

  // Each function: its declaration, its operations (from start()), its PAYLOAD_STATE renewal, and the
  // Device's state of each inhibition and measurement its catalogue entry lists, which outlasts a restart.
  const track = (p: PayloadDecl) => p.functions.map((f) => {
    const entry = functionEntry(decl, p, f.functionId);
    return {
      p, f, traits: traitsOf(f.capabilityFlags, f.activationPattern),
      behaviour: behaviours.find((b) => b.manager === decl.id && b.payloadId === p.payloadId && b.functionId === f.functionId),
      ops: undefined as unknown as ReturnType<typeof functionOperations>,
      seq: 0, generation: 0, renewUntil: -1, kept: false,
      resourceSeq: 0,
      inhibits: (entry?.inhibitions ?? []).map((i: any) => ({
        id: i.inhibitId as number, prevents: i.prevents as unknown[], state: 'CLEAR', reason: 'UNKNOWN', measurementId: 0, role: 'UNKNOWN', seq: 0, generation: 0,
      })) as Inhibit[],
      measures: (entry?.measurements ?? []).map((m: any) => ({
        id: m.measurementId as number, kind: m.measurementKind as number, value: NaN, validity: 'NOT_AVAILABLE', health: 'NOMINAL', seq: 0, changedMs: -Infinity, pending: false,
      })) as Measure[],
      /** The link to its Device is lost: nothing new to report. */
      lost: false,
    };
  });
  const functions = payloads.flatMap(track);
  type Fn = (typeof functions)[number];
  /** Connects a function, and schedules its Device's own events. */
  const setUp = (fn: Fn) => {
    connect(fn);
    const at = { payload_id: fn.p.payloadId, function_id: fn.f.functionId };
    for (const ev of fn.behaviour?.events ?? []) {
      io.after(ev.atMs, () => {
        if (fn.lost) return;
        if (ev.health) {
          fn.ops.fn.health = short('PAYLOAD_HEALTH_', ev.health);
          io.device(`Device interface: health ${fn.ops.fn.health.toLowerCase()}`, at, RULES.device, true);
          changed(fn);
        }
        if (ev.activationState) {
          const state = short('PAYLOAD_ACTIVATION_STATE_', ev.activationState) as State;
          io.device(`Device interface: ${state.toLowerCase()}`, { ...at, change_source: ev.changeSource }, RULES.device, true);
          fn.ops.event(state, short('PAYLOAD_CHANGE_SOURCE_', ev.changeSource!));
        }
        if (ev.profileEvent) {
          // An event only notifies: the change it explains is reported first, as a state (GP #events).
          io.device(`Device interface: ${ev.profileEvent.eventId}`, { ...at, ...ev.profileEvent.data }, RULES.device, true);
          sendEvent(fn, ev.profileEvent);
        }
      });
    }
    // shortcut: a Device event for an inhibition or measurement the catalogue does not list is ignored.
    for (const ev of fn.behaviour?.inhibitions ?? []) {
      io.after(ev.atMs, () => {
        const rec = fn.inhibits.find((r) => r.id === ev.inhibitId);
        if (!rec || fn.lost) return;
        const state = short('PAYLOAD_INHIBIT_STATE_', ev.inhibitState);
        io.device(`Device interface: inhibition ${rec.id} ${state.toLowerCase()}`, { ...at, inhibit_id: rec.id }, RULES.device, true);
        Object.assign(rec, {
          state, reason: ev.inhibitReason ? short('PAYLOAD_INHIBIT_REASON_', ev.inhibitReason) : rec.reason,
          measurementId: ev.measurementId ?? rec.measurementId,
          role: ev.measurementRole ? short('PAYLOAD_INHIBIT_MEASUREMENT_ROLE_', ev.measurementRole) : rec.role,
        });
        reportInhibit(fn, rec, INHIBIT_RULES.reported);
      });
    }
    for (const ev of fn.behaviour?.measurements ?? []) {
      io.after(ev.atMs, () => {
        const rec = fn.measures.find((r) => r.id === ev.measurementId);
        if (!rec || fn.lost) return;
        const validity = short('PAYLOAD_MEASUREMENT_VALIDITY_', ev.measurementValidity ?? 'PAYLOAD_MEASUREMENT_VALIDITY_VALID');
        const health = short('PAYLOAD_HEALTH_', ev.health ?? 'PAYLOAD_HEALTH_NOMINAL');
        io.device(`Device interface: measurement ${rec.id} ${validity === 'VALID' ? ev.value : validity.toLowerCase()}`, { ...at, measurement_id: rec.id }, RULES.device, true);
        const moved = validity !== rec.validity || health !== rec.health;
        Object.assign(rec, { value: ev.value ?? NaN, validity, health });
        if (moved) measurementChanged(fn, rec); // a new value alone waits for a request or the schedule
      });
    }
    const lostAt = fn.behaviour?.linkLostAtMs;
    if (lostAt !== undefined) {
      io.after(lostAt, () => {
        io.device('Device interface: link to the device lost', at, INHIBIT_RULES.deviceLost, true);
        fn.lost = true;
      });
    }
    for (const ev of fn.behaviour?.resource?.events ?? []) {
      io.after(ev.atMs, () => {
        io.device(`Device interface: ${ev.change}`, { payload_id: fn.p.payloadId, function_id: fn.f.functionId, change_source: ev.changeSource }, RULES.device, true);
        fn.ops.unitsEvent(ev.change, short('PAYLOAD_CHANGE_SOURCE_', ev.changeSource));
      });
    }
  };
  const find = (payloadId: number, functionId: number) => functions.find(({ p, f }) => p.payloadId === payloadId && f.functionId === functionId);

  const payloadInfo = ({ p, f }: Fn, rule: Rule) =>
    io.send('PAYLOAD_INFO', {
      ...clock(), instance_epoch: epochs.get(p.payloadId)!, descriptor_revision: descriptorOf(p.payloadId, f.functionId),
      capability_flags: f.capabilityFlags.reduce((bits, flag) => bits | enumValue(flag), 0),
      payload_id: p.payloadId, function_id: f.functionId, function_type: enumValue(f.type), ...ids,
      payload_category: enumValue(p.category), activation_pattern: enumValue(f.activationPattern),
      payload_label: p.label, function_label: f.label,
    }, rule);

  /** One new PAYLOAD_STATE observation, renewed while the rules keep it current. */
  const reportState = (fn: Fn, rule: Rule) => {
    if (fn.lost || down) return;
    const s = fn.ops.fn;
    io.send('PAYLOAD_STATE', {
      ...clock(), instance_epoch: epochs.get(fn.p.payloadId)!, report_sequence: ++fn.seq, valid_for_msec: VALID_MS,
      time_uncertainty_usec: REPORT_UNCERTAINTY_USEC, payload_id: fn.p.payloadId, function_id: fn.f.functionId, ...ids,
      availability: s.availability, activation_state: s.state, health: s.health, data_quality: 'NOT_APPLICABLE',
      change_source: s.changeSource, change_requester_system_id: s.changeRequester.system, change_requester_component_id: s.changeRequester.component,
      self_activation: selfActivation(s.state, fn.traits),
    }, rule);
    const generation = ++fn.generation;
    io.after(RENEW_MS, () => {
      if (fn.generation === generation && io.now <= fn.renewUntil) reportState(fn, RULES.renewal);
    });
  };
  /** A lifecycle change: renewed while kept current, then for three validity periods after leaving. */
  const changed = (fn: Fn) => {
    const kept = keptCurrent(fn.ops.fn.state, fn.traits);
    if (kept) fn.renewUntil = Infinity;
    else if (fn.kept || io.now < fn.renewUntil) fn.renewUntil = io.now + 3 * VALID_MS;
    fn.kept = kept;
    reportState(fn, RULES.stateChange);
  };

  /** One new PAYLOAD_RESOURCE observation. It is not renewed as PAYLOAD_STATE is: without a stream rule it goes stale. */
  const reportResource = (fn: Fn, rule: Rule) => {
    const u = fn.ops.units;
    if (!u || !fn.traits.flags.has('RESOURCE') || fn.lost || down) return;
    io.send('PAYLOAD_RESOURCE', {
      ...clock(), instance_epoch: epochs.get(fn.p.payloadId)!, report_sequence: ++fn.resourceSeq, valid_for_msec: VALID_MS,
      time_uncertainty_usec: REPORT_UNCERTAINTY_USEC, replenishment_epoch: u.epoch,
      remaining_count: u.known ? u.remaining : UINT32_MAX, capacity: u.capacity,
      payload_id: fn.p.payloadId, function_id: fn.f.functionId, resource_id: fn.f.functionId, ...ids,
      resource_state: !u.known ? 'UNKNOWN' : u.remaining ? 'AVAILABLE' : 'EXHAUSTED',
    }, rule);
  };

  /** One new PAYLOAD_INHIBIT observation, renewed for as long as the instance lasts. */
  const reportInhibit = (fn: Fn, rec: Inhibit, rule: Rule) => {
    if (fn.lost || down) return; // before startup, the startup announcement carries it
    io.send('PAYLOAD_INHIBIT', {
      ...clock(), instance_epoch: epochs.get(fn.p.payloadId)!, report_sequence: ++rec.seq, valid_for_msec: INHIBIT_VALID_MS,
      time_uncertainty_usec: REPORT_UNCERTAINTY_USEC, payload_id: fn.p.payloadId, function_id: fn.f.functionId, ...ids,
      inhibit_id: rec.id, measurement_id: rec.measurementId, inhibit_state: rec.state, inhibit_reason: rec.reason, measurement_role: rec.role,
    }, rule);
    const generation = ++rec.generation;
    io.after(INHIBIT_RENEW_MS, () => { if (rec.generation === generation) reportInhibit(fn, rec, INHIBIT_RULES.reported); });
  };
  const reportInhibits = (fn: Fn) => fn.inhibits.forEach((rec) => reportInhibit(fn, rec, INHIBIT_RULES.reported));
  /** One new PAYLOAD_MEASUREMENT observation; its value is NaN unless VALID. */
  const reportMeasurement = (fn: Fn, rec: Measure, rule: Rule) => {
    if (fn.lost || down) return;
    io.send('PAYLOAD_MEASUREMENT', {
      ...clock(), instance_epoch: epochs.get(fn.p.payloadId)!, report_sequence: ++rec.seq, valid_for_msec: MEASUREMENT_VALID_MS,
      time_uncertainty_usec: REPORT_UNCERTAINTY_USEC, payload_id: fn.p.payloadId, function_id: fn.f.functionId, ...ids,
      measurement_id: rec.id, measurement_kind: rec.kind, value: rec.validity === 'VALID' ? rec.value : NaN,
      measurement_validity: rec.validity, health: rec.health, measurement_flags: 0,
    }, rule);
  };
  /** A change of validity or health goes out at once, or at the end of half a validity period after the last, with the latest value. */
  const measurementChanged = (fn: Fn, rec: Measure) => {
    if (rec.pending) return;
    const send = () => {
      rec.pending = false;
      rec.changedMs = io.now;
      reportMeasurement(fn, rec, INHIBIT_RULES.measurementChange);
    };
    const wait = rec.changedMs + MEASUREMENT_VALID_MS / 2 - io.now;
    if (wait <= 0) return send();
    rec.pending = true;
    io.after(wait, send);
  };

  const status = (fn: Fn | undefined, op: Op, e: Ending) => {
    const r = op.request;
    const output = e.output === undefined ? [] : utf8(e.output);
    const fields: Fields = {
      result_time_usec: clk.usec(io.now), requested_instance_epoch: r.instance_epoch, current_instance_epoch: fn ? epochs.get(fn.p.payloadId)! : 0n,
      request_id: r.request_id, session_id: r.session_id, descriptor_revision: r.descriptor_revision,
      payload_id: r.payload_id, function_id: r.function_id, profile_version: r.profile_version,
      action_id: r.action_id, property_id: r.property_id, binding_id: r.binding_id,
      responder_system_id: decl.systemId, responder_component_id: decl.componentId, time_basis: clk.basis,
      operation: r.operation, stage: e.stage, result: e.result, progress_pct: e.progressPct ?? 255,
      output_len: output.length, output: [...output, ...Array(64 - output.length).fill(0)],
      cancel_time_usec: e.cancelTime ?? op.cancelTime ?? 0n,
      requester_system_id: r.requester_system_id, requester_component_id: r.requester_component_id,
      preempting_system_id: e.preempting?.system ?? 0, preempting_component_id: e.preempting?.component ?? 0,
      preempting_change_source: e.preempting?.source ?? 'UNKNOWN',
    };
    // An answer to a cancel changes nothing, so a repeat of the request is still answered with the request's own status.
    if (e.cancelTime === undefined) op.stage = e.stage;
    if (op.record && e.cancelTime === undefined) {
      op.record.status = fields;
      if (!['RECEIVED', 'ACCEPTED', 'EXECUTING', 'CANCELLING'].includes(e.stage)) op.record.finalMs ??= io.now;
    }
    send(fields, op.source, e.rule ?? ruleFor(e, op, fn?.traits));
  };
  /** A status goes to the packet source of the request it answers. */
  const send = (fields: Fields, to: Op['source'], rule: Rule) =>
    io.send('PAYLOAD_OPERATION_STATUS', { ...fields, target_system: to.system, target_component: to.component }, rule);

  /** Operator control: the system manager's latest CONTROL_STATUS, and the GCS in control of this component itself. */
  let systemControl: Control | undefined;
  let ownControl: Control | undefined;
  /** Its own controlling GCS while one holds that control, else the system manager's; undefined while it applies none. */
  const control = () => (ownControl?.main || !systemControl ? ownControl : systemControl);
  /** Its own CONTROL_STATUS, on each change and at 1 Hz while a GCS holds control of it; it stops once it falls back to the system manager's. */
  let ownStream = 0;
  const publishOwn = () => {
    const n = ++ownStream;
    const send = () => {
      if (n !== ownStream || down) return;
      io.send('CONTROL_STATUS', statusFields(ownControl ?? { main: 0, secondary: [], takeover: true }, false), RULES.controlGranted);
      if (ownControl?.main) io.after(CONTROL_STATUS_MS, send);
    };
    send();
  };
  /** MAV_CMD_REQUEST_OPERATOR_CONTROL addressed to this component. */
  const requestControl = (m: any) => {
    if (decl.ownControl === false) return ack(mavlink20.MAV_RESULT_UNSUPPORTED, RULES.ownControlUnsupported);
    const requester = m._header.srcSystem;
    // The sender must be the GCS it asks control for. shortcut: a single GCS system ID only, no ranges; add ranges when a Scenario needs a range of GCS.
    if (m.param4 !== requester) return ack(mavlink20.MAV_RESULT_DENIED, RULES.controlGranted);
    const current = control();
    if (m.param1 === 0) { // a release: back to the system manager's controlling GCS
      if (ownControl && ownControl.main === requester) ownControl.main = 0;
    } else if (current?.main && current.main !== requester && !current.takeover) {
      ack(mavlink20.MAV_RESULT_FAILED, RULES.takeoverRefused);
      // development.xml: it then sends the same command to the owning GCS, to notify it of the request.
      return io.send('COMMAND_LONG', {
        target_system: current.main, target_component: 0, command: mavlink20.MAV_CMD_REQUEST_OPERATOR_CONTROL,
        param1: m.param1, param2: m.param2, param3: m.param3, param4: m.param4,
      }, RULES.takeoverRefused);
    } else {
      ownControl = { main: requester, secondary: systemControl?.secondary ?? [], takeover: m.param2 === 1 };
    }
    ack(mavlink20.MAV_RESULT_ACCEPTED, RULES.controlGranted);
    publishOwn();
  };

  const operationRequest = (m: any) => {
    const request = named(m) as Fields & { operation: any; time_basis: string };
    const source = { system: m._header.srcSystem, component: m._header.srcComponent };
    const fn = find(request.payload_id as number, request.function_id as number);
    const verdict = processRequest(request, source, {
      systemId: decl.systemId, componentId: decl.componentId, nowMs: io.now, records,
      clock: clk, control: control(), authorised: decl.authorisedSystems,
      lookup: () => fn && {
        traits: fn.traits, instanceEpoch: epochs.get(fn.p.payloadId)!, descriptorRevision: descriptorOf(fn.p.payloadId, fn.f.functionId), profiles: fn.f.profiles ?? [],
        replacedSince: (epoch) => replacedSince(fn.p.payloadId, epoch),
      },
    });
    const op: Op = { request, operation: request.operation, source };
    switch (verdict.answer) {
      case 'ignore': return;
      case 'repeat': {
        const rec = verdict.record;
        const how = records.compare(rec, request);
        // An identical repeat gets the recorded status, with its recorded time; anything else is answered under its own key.
        if (how === 'identical') return send(rec.status!, source, RULES.repeat);
        const e = how === 'profile-mismatch' ? { stage: 'REJECTED', result: 'PROFILE_MISMATCH' } : { stage: 'UNKNOWN', result: 'DUPLICATE' };
        return status(fn, op, { ...e, rule: RULES.repeat });
      }
      case 'reject':
        return status(fn, { ...op, record: verdict.record }, { stage: 'REJECTED', result: verdict.result, ...(verdict.result === 'NOT_IN_CONTROL' && { rule: RULES.notInControl }), ...(verdict.result === 'DENIED' && { rule: RULES.denied }) });
      case 'check-condition': {
        const accepted: Op = { ...op, operation: verdict.operation, record: verdict.record, stop: verdict.stop, profile: verdict.profile };
        if (verdict.record) outstanding.set(verdict.record, { fn: fn!, op: accepted, cancel: cancelDeclaration(fn!, accepted) });
        return fn!.ops.request(accepted);
      }
    }
  };

  /** Each recorded request that passed steps 1 to 12, with its function and the cancel declaration in force at its acceptance. */
  const outstanding = new WeakMap<RequestRecord, { fn: Fn; op: Op; cancel?: { cancellable?: boolean; cancelResponseMsec?: number } }>();
  const GENERIC_KEY: Record<string, string> = { ARM: 'arm', DISARM: 'disarm', ACTIVATE: 'activate', DEACTIVATE: 'deactivate', RESET: 'reset', RUN_SELF_TEST: 'self-test' };
  /** A profile action declares it in its profile, a generic operation in its catalogue entry's genericOperations. */
  const cancelDeclaration = (fn: Fn, op: Op) => {
    if (op.profile) return op.profile.action;
    const entry = decl.catalogue?.payloads?.find((p: any) => p.payloadId === fn.p.payloadId)?.functions?.find((f: any) => f.functionId === fn.f.functionId);
    return entry?.genericOperations?.[GENERIC_KEY[op.request.operation as string]];
  };

  /** PAYLOAD_OPERATION_CANCEL, checked in the cancellation order (GP #cancellation). */
  const operationCancel = (m: any) => {
    const c = named(m) as Fields & { time_basis: string };
    const source = { system: m._header.srcSystem, component: m._header.srcComponent };
    // 1. Steps 1 to 3 of the processing order: no status.
    if (c.target_system !== decl.systemId || c.target_component !== decl.componentId) return;
    if (c.requester_system_id !== source.system || c.requester_component_id !== source.component) return;
    if (!c.requester_system_id || !c.requester_component_id || !c.session_id) return;
    // 2. No record of the target, or of its outcome, or another payload or function: no status.
    const rec = records.find(c, io.now);
    if (!rec?.status || rec.request.payload_id !== c.payload_id || rec.request.function_id !== c.function_id) return;
    const timeUsec = c.request_time_usec as bigint;
    // 3. A target that has finished is answered as a repeat would be, with this cancel's time.
    if (rec.finalMs !== undefined) return send({ ...rec.status, cancel_time_usec: timeUsec }, source, CANCEL_RULE);
    const target = outstanding.get(rec)!;
    const answer = (result: string) => status(target.fn, target.op, { stage: target.op.stage!, result, cancelTime: timeUsec, rule: CANCEL_RULE });
    // 4. Authorisation; operator control never refuses a cancel (GP #operator-control).
    if (decl.authorisedSystems && source.system !== decl.systemId && !decl.authorisedSystems.includes(source.system)) return answer('DENIED');
    // 5. Freshness, as step 9 judges a request.
    const stamped = clk.stampedMs(c);
    const valid = c.valid_for_msec as number;
    if (stamped === undefined || !valid || valid > 60000 || stamped > io.now + TOLERANCE_MS || io.now > stamped + valid) return answer('EXPIRED');
    // 6. A property request, a stop, or an operation not declared cancellable when it was accepted.
    const { op, cancel } = target;
    if (op.stop || op.profile?.property || !cancel?.cancellable) return answer('UNSUPPORTED');
    // 7. The Device decides, within the declared bound.
    target.fn.ops.cancel(op, timeUsec, cancel.cancelResponseMsec!);
  };

  /**
   * Step 13: a declared constraint excludes a profile action while another member action executes on any
   * function. A stop never reaches this check (GP #stops).
   */
  const excluded = (fn: Fn, op: Op) => {
    const action = (g: Fn, o: Op) => o.profile?.action && !o.stop ? memberKey(`${g.p.payloadId}.${g.f.functionId}.${o.profile.doc.profileId}`, o.profile.action.actionKey) : undefined;
    const mine = action(fn, op);
    if (!mine) return false;
    const running = new Set(functions.flatMap((g) => g.ops.outstanding().map((o) => action(g, o))));
    const bindings = functions.flatMap(({ p, f }) => (f.profiles ?? []).map((doc) => ({ instanceKey: `${p.payloadId}.${f.functionId}.${doc.profileId}`, doc })));
    return exclusiveGroups(published?.constraints, bindings).some((g) => g.includes(mine) && g.some((k) => k !== mine && running.has(k)));
  };

  /** Gives the function a fresh set of operations; those of the one before are cut off, whatever their Device still does. */
  const connect = (fn: Fn, state?: State) => {
    const ops = functionOperations(fn.traits, fn.behaviour, io.after, {
      status: (op, e) => fn.ops === ops && status(fn, op, e),
      changed: () => fn.ops === ops && changed(fn),
      unitsChanged: () => fn.ops === ops && reportResource(fn, RULES.resourceChange),
      inhibited: (operation, activeOnly) => fn.inhibits.some((r) => prevents(operation, r.prevents, r.state, activeOnly)),
      excluded: (op) => excluded(fn, op),
      device: (name, operation, fromDevice) => fn.ops === ops
        && io.device(name, { payload_id: fn.p.payloadId, function_id: fn.f.functionId, operation }, RULES.device, fromDevice),
    }, state);
    fn.ops = ops;
    fn.generation++; // ends the renewals of the one before
    fn.seq = 0;
    fn.resourceSeq = 0;
    for (const r of [...fn.inhibits, ...fn.measures]) r.seq = 0;
    for (const r of fn.inhibits) r.generation++; // ends their renewals until the new instance reports them
    fn.kept = keptCurrent(ops.fn.state, fn.traits);
    fn.renewUntil = fn.kept ? Infinity : -1;
  };

  /**
   * The reporting process restarts: it keeps the Device's state, and loses its records, its rules and every outstanding request.
   * `powerOn`: the payload was mated again after a demate, so its Device starts in its initial state too.
   */
  const restart = (powerOn = false) => {
    managerEpoch++;
    reportSequence = 0;
    restarted = true;
    down = true;
    retired.clear();
    records.clear();
    for (const p of payloads) epochs.set(p.payloadId, ++lastEpoch);
    revision = 1; // a new manager epoch starts the catalogue revision again (PM #runtime-changes)
    eventSeq = 0;
    sentEvents.clear();
    bootMs = io.now;
    reset = true;
    publish();
    for (const fn of functions) {
      const { fn: { health }, units } = fn.ops;
      connect(fn, powerOn ? undefined : fn.ops.resting());
      if (!powerOn) fn.ops.fn.health = health;
      if (units) Object.assign(fn.ops.units!, units); // the units are the Device's, and outlast the reporting process
    }
    queries.discard(); // a restart may discard rules; this one always does
    Object.assign(clk, managerClock(decl.clock, io.now)); // a monotonic clock starts again; everything holding clk sees it
    io.after(STARTUP_MS, () => {
      down = false;
      catalogueStatus(RULES.restart);
      for (const fn of functions) payloadInfo(fn, RULES.restart);
      for (const fn of functions) reportState(fn, RULES.restart);
      functions.forEach(reportInhibits);
      if (hasEvents) currentSequence(); // with the reset flag
    });
  };

  /** The payload is pulled off the Connector with this manager: it falls silent, and its outstanding requests and rules end with it. */
  const demate = () => {
    down = true;
    for (const fn of functions) connect(fn); // cut off whatever its Device was doing
    queries.discard();
  };

  /** The Device replaces the payload: a new instance, in its initial state, and the old one's requests end. */
  const hotSwap = (payloadId: number) => {
    if (!epochs.has(payloadId)) return;
    retired.add(`${payloadId}/${epochs.get(payloadId)}`);
    epochs.set(payloadId, ++lastEpoch);
    // A stop that carried epoch 0 keeps its record across replacements.
    records.clear((r) => r.request.payload_id !== payloadId || (r.stop && r.request.instance_epoch === 0n));
    io.device('Device interface: payload replaced', { payload_id: payloadId }, RULES.device, true);
    const swapped = functions.filter((fn) => fn.p.payloadId === payloadId);
    for (const fn of swapped) {
      fn.ops.retire({ stage: 'FAILED', result: 'STALE_INSTANCE', rule: RULES.replaced });
      connect(fn);
    }
    revision++;
    publish();
    if (decl.catalogue) catalogueStatus(CATALOGUE_RULES.change); // the new instance epoch is in the catalogue
    for (const fn of swapped) payloadInfo(fn, RULES.replaced);
    swapped.forEach(reportInhibits);
  };

  /** The COMMAND_LONG being answered. */
  let asked: any;
  const ack = (result: number, rule: Rule) => {
    const { srcSystem, srcComponent } = asked._header;
    io.send('COMMAND_ACK', { command: asked.command, result, target_system: srcSystem, target_component: srcComponent }, rule);
  };
  // One output path, the Connector. Behind a Router it is the manager's link to the Router, so every Client shares its rules, budget and reserve.
  const queries = streams({
    now: () => io.now,
    bitsPerSecond: () => io.bitsPerSecond,
    // The resource_id of a function that reports a resource is its function_id (RULES.resourceQuery's reading).
    functions: () => functions.map(({ p, f, ops, traits, inhibits, measures }) => ({
      payloadId: p.payloadId, functionId: f.functionId, ...(ops.units && traits.flags.has('RESOURCE') ? { resourceId: f.functionId } : {}),
      inhibitIds: inhibits.map((r) => r.id), measurementIds: measures.map((r) => r.id),
    })),
    catalogue: !!decl.catalogue,
    after: (ms, action) => io.after(ms, action),
    ack,
    report(message, target, rule, correlation) {
      const fn = target && find(target.payloadId, target.functionId)!;
      if (message === 'PAYLOAD_STATE') return reportState(fn!, rule);
      if (message === 'PAYLOAD_INFO') return payloadInfo(fn!, rule);
      if (message === 'PAYLOAD_RESOURCE') return reportResource(fn!, rule);
      if (message === 'PAYLOAD_INHIBIT') return reportInhibit(fn!, fn!.inhibits.find((r) => r.id === target!.recordId)!, rule);
      if (message === 'PAYLOAD_MEASUREMENT') return reportMeasurement(fn!, fn!.measures.find((r) => r.id === target!.recordId)!, rule);
      const { srcSystem, srcComponent } = asked._header;
      catalogueStatus(rule, correlation && {
        ...correlation, requester_system_id: srcSystem, requester_component_id: srcComponent, target_system: srcSystem, target_component: srcComponent,
      });
    },
    statustext: (text, rule) => io.send('STATUSTEXT', { severity: mavlink20.MAV_SEVERITY_NOTICE, text }, rule),
  });

  return {
    id: decl.id, name: decl.name, role: 'Payload Manager', tx: endpoint(decl.systemId, decl.componentId),
    fault(f) {
      if (f.fault === 'restart') restart();
      else if (f.fault === 'hot-swap') hotSwap(f.payloadId);
      else if (f.fault === 'demate') demate();
      else if (f.fault === 'mate') restart(true);
    },
    start(own) {
      io = own;
      down = true; // until its first frame
      functions.forEach(setUp);
      io.after(STARTUP_MS, () => {
        down = false;
        heartbeat();
        if (hasEvents) sequenceLoop();
        catalogueStatus(RULES.announce);
        for (const fn of functions) payloadInfo(fn, RULES.announce);
        functions.forEach(reportInhibits);
      });
    },
    linkChanged: () => queries.capacityChanged(),
    change(c: InventoryChange) {
      if ('redescribe' in c) {
        const fn = find(c.redescribe.payloadId, c.redescribe.functionId);
        if (!fn) return;
        const key = `${fn.p.payloadId}/${fn.f.functionId}`;
        descriptors.set(key, descriptorOf(fn.p.payloadId, fn.f.functionId) + 1);
        if (c.redescribe.label) fn.f.label = c.redescribe.label;
        // An accepted request runs on to its real outcome; a new one must name the new descriptor.
        revision++;
        publish();
        if (decl.catalogue) catalogueStatus(CATALOGUE_RULES.change);
        return payloadInfo(fn, RULES.redescribed);
      }
      if ('attach' in c) {
        const attached = structuredClone(c.attach);
        payloads.push(attached);
        epochs.set(attached.payloadId, ++lastEpoch);
        const added = track(attached);
        functions.push(...added);
        added.forEach(setUp);
        revision++;
        publish();
        catalogueStatus(decl.catalogue ? CATALOGUE_RULES.change : RULES.announce);
        for (const fn of added) payloadInfo(fn, RULES.announce);
        added.forEach(reportInhibits);
        return queries.capacityChanged();
      }
      const gone = functions.filter(({ p, f }) => p.payloadId === c.remove.payloadId && (c.remove.functionId === undefined || f.functionId === c.remove.functionId));
      for (const fn of gone) {
        fn.ops.fn.availability = 'NOT_PRESENT';
        fn.renewUntil = -1;
        for (const r of fn.inhibits) r.generation++; // silence never removes an inhibition; the next catalogue does
        reportState(fn, CATALOGUE_RULES.removal);
        functions.splice(functions.indexOf(fn), 1);
        fn.p.functions = fn.p.functions.filter((f) => f !== fn.f);
      }
      for (const p of payloads.filter((p) => !p.functions.length)) payloads.splice(payloads.indexOf(p), 1);
      revision++;
      publish();
      catalogueStatus(decl.catalogue ? CATALOGUE_RULES.change : RULES.announce);
      queries.capacityChanged(); // stops the schedules of removed functions; their rules stay installed
    },
    receive(m) {
      if (down) return;
      if (m._name === 'PAYLOAD_OPERATION_REQUEST') return operationRequest(m);
      if (m._name === 'PAYLOAD_OPERATION_CANCEL') return operationCancel(m);
      if (m._name === 'REQUEST_EVENT') return requestEvent(m);
      if (ftp(m, io)) return;
      if (m._name === 'TIMESYNC') {
        // A probe (tc1 0) addressed to this component gets its ts1 back with this clock's time, in nanoseconds.
        const { tc1, ts1 } = values(m);
        if (clk.basis === 'INSTANCE_MONOTONIC' && !tc1 && m.target_system === decl.systemId && m.target_component === decl.componentId) {
          io.send('TIMESYNC', { tc1: clk.usec(io.now) * 1000n, ts1, target_system: m._header.srcSystem, target_component: m._header.srcComponent }, RULES.timesyncAnswer);
        }
        return;
      }
      // Only its own system's system manager sets the system's controlling GCS.
      if (m._name === 'CONTROL_STATUS') {
        const s = readStatus(m);
        if (s.systemManager && m._header.srcSystem === decl.systemId) systemControl = s.control;
        return;
      }
      if (m._name !== 'COMMAND_LONG' || m.target_system !== decl.systemId || m.target_component !== decl.componentId) return;
      asked = m;
      if (m.command === mavlink20.MAV_CMD_REQUEST_OPERATOR_CONTROL) return requestControl(m);
      if (decl.catalogue && m.command === mavlink20.MAV_CMD_REQUEST_MESSAGE && m.param1 === mavlink20.MAVLINK_MSG_ID_COMPONENT_METADATA) {
        ack(mavlink20.MAV_RESULT_ACCEPTED, CATALOGUE_RULES.metadata);
        return io.send('COMPONENT_METADATA', { time_boot_ms: io.now, file_crc: crc32(general), uri: `mftp://${GENERAL_PATH}` }, CATALOGUE_RULES.metadata);
      }
      queries.command(m);
    },
  };
}

/** The rule behind a status that names none. */
function ruleFor(e: Ending, op: Op, traits?: Traits): Rule {
  if (e.result === 'PREEMPTED') return RULES.preempted;
  if (e.result === 'WRONG_STATE') return RULES.lifecycle;
  if (e.result === 'EXPIRED') return RULES.expired;
  if (e.stage === 'REJECTED') return RULES.processingOrder;
  if (traits && protectiveOf(op.operation, traits)) return RULES.protective;
  return op.stop ? RULES.stop : RULES.operation;
}

interface Inhibit { id: number; prevents: unknown[]; state: string; reason: string; measurementId: number; role: string; seq: number; generation: number }
interface Measure { id: number; kind: number; value: number; validity: string; health: string; seq: number; changedMs: number; pending: boolean }

const hexBytes = (hex: string) => hex.match(/../g)!.map((b) => parseInt(b, 16));
