// The Payload Manager's fixed protocol behaviour. A Project only declares what it presents;
// a manager with a catalogue section is a Catalogue Payload Manager (catalogue.ts, ftp.ts),
// any other a Runtime-only Payload Manager. The rules live in their own modules:
// processing.ts (processing order), records.ts (request records and repeats), lifecycle.ts
// (lifecycle rules), operations.ts (step 13, stops, the Device's answers), device.ts (Device).
import { CATALOGUE_PATH, CATALOGUE_RULES, GENERAL_PATH, catalogueDocument, crc32, fileBytes, generalMetadata } from './catalogue.ts';
import { REPORT_UNCERTAINTY_USEC, managerClock } from './clock.ts';
import { type Control, readStatus, statusFields } from './control.ts';
import { type Fields, endpoint, enumValue, named, values } from './codec.ts';
import type { Io, Party } from './engine.ts';
import { type State, type Traits, keptCurrent, protectiveOf, selfActivation, traitsOf } from './lifecycle.ts';
import { mavlink20 } from './mavlink.ts';
import { type Ending, type Op, functionOperations } from './operations.ts';
import { ftpServer } from './ftp.ts';
import { processRequest } from './processing.ts';
import type { DeviceBehaviour, InventoryChange, PayloadDecl, PayloadManagerDecl } from './project.ts';
import { records as recordStore } from './records.ts';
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

export function payloadManager(decl: PayloadManagerDecl, behaviours: DeviceBehaviour[] = []): Party {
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
  const publish = () => { if (decl.catalogue) catalogue = fileBytes(catalogueDocument(decl, payloads, revision, managerEpoch, (id) => epochs.get(id)!)); };
  const general = generalMetadata();
  const ftp = ftpServer({ system: decl.systemId, component: decl.componentId }, () => ({ [GENERAL_PATH]: general, [CATALOGUE_PATH]: catalogue }));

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
  const descriptorRevision = 1;
  const records = recordStore(clk);
  publish();

  // Each function: its declaration, its operations (from start()), and its PAYLOAD_STATE renewal.
  const track = (p: PayloadDecl) => p.functions.map((f) => ({
    p, f, traits: traitsOf(f.capabilityFlags, f.activationPattern),
    behaviour: behaviours.find((b) => b.manager === decl.id && b.payloadId === p.payloadId && b.functionId === f.functionId),
    ops: undefined as unknown as ReturnType<typeof functionOperations>,
    seq: 0, generation: 0, renewUntil: -1, kept: false,
    resourceSeq: 0,
  }));
  const functions = payloads.flatMap(track);
  type Fn = (typeof functions)[number];
  /** Connects a function, and schedules its Device's own events. */
  const setUp = (fn: Fn) => {
    connect(fn);
    for (const ev of fn.behaviour?.events ?? []) {
      io.after(ev.atMs, () => {
        const state = short('PAYLOAD_ACTIVATION_STATE_', ev.activationState) as State;
        io.device(`Device interface: ${state.toLowerCase()}`, { payload_id: fn.p.payloadId, function_id: fn.f.functionId, change_source: ev.changeSource }, RULES.device, true);
        fn.ops.event(state, short('PAYLOAD_CHANGE_SOURCE_', ev.changeSource));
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
      ...clock(), instance_epoch: epochs.get(p.payloadId)!, descriptor_revision: descriptorRevision,
      capability_flags: f.capabilityFlags.reduce((bits, flag) => bits | enumValue(flag), 0),
      payload_id: p.payloadId, function_id: f.functionId, function_type: enumValue(f.type), ...ids,
      payload_category: enumValue(p.category), activation_pattern: enumValue(f.activationPattern),
      payload_label: p.label, function_label: f.label,
    }, rule);

  /** One new PAYLOAD_STATE observation, renewed while the rules keep it current. */
  const reportState = (fn: Fn, rule: Rule) => {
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
      // shortcut: renewals share the Connector with everything else; ticket 07 brings the reserve and budgets.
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
    if (!u || !fn.traits.flags.has('RESOURCE')) return;
    io.send('PAYLOAD_RESOURCE', {
      ...clock(), instance_epoch: epochs.get(fn.p.payloadId)!, report_sequence: ++fn.resourceSeq, valid_for_msec: VALID_MS,
      time_uncertainty_usec: REPORT_UNCERTAINTY_USEC, replenishment_epoch: u.epoch,
      remaining_count: u.known ? u.remaining : UINT32_MAX, capacity: u.capacity,
      payload_id: fn.p.payloadId, function_id: fn.f.functionId, resource_id: fn.f.functionId, ...ids,
      resource_state: !u.known ? 'UNKNOWN' : u.remaining ? 'AVAILABLE' : 'EXHAUSTED',
    }, rule);
  };

  const status = (fn: Fn | undefined, op: Op, e: Ending) => {
    const r = op.request;
    const fields: Fields = {
      result_time_usec: clk.usec(io.now), requested_instance_epoch: r.instance_epoch, current_instance_epoch: fn ? epochs.get(fn.p.payloadId)! : 0n,
      request_id: r.request_id, session_id: r.session_id, descriptor_revision: r.descriptor_revision,
      payload_id: r.payload_id, function_id: r.function_id, profile_version: r.profile_version,
      action_id: r.action_id, property_id: r.property_id, binding_id: r.binding_id,
      responder_system_id: decl.systemId, responder_component_id: decl.componentId, time_basis: clk.basis,
      operation: r.operation, stage: e.stage, result: e.result, progress_pct: 255,
      requester_system_id: r.requester_system_id, requester_component_id: r.requester_component_id,
      preempting_system_id: e.preempting?.system ?? 0, preempting_component_id: e.preempting?.component ?? 0,
      preempting_change_source: e.preempting?.source ?? 'UNKNOWN',
    };
    if (op.record) {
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
  /** MAV_CMD_REQUEST_OPERATOR_CONTROL addressed to this component: it supports control of its own component. */
  const requestControl = (m: any) => {
    const requester = m._header.srcSystem;
    // The sender must be the GCS it asks control for. shortcut: no ranges of GCS system IDs.
    if (m.param4 !== requester) return ack(mavlink20.MAV_RESULT_DENIED, RULES.controlGranted);
    const current = control();
    if (m.param1 === 0) { // a release: back to the system manager's controlling GCS
      if (ownControl?.main === requester) ownControl = { ...ownControl, main: 0 };
    } else if (current?.main && current.main !== requester && !current.takeover) {
      return ack(mavlink20.MAV_RESULT_FAILED, RULES.controlGranted); // shortcut: the GCS in control is not asked to allow takeover
    } else {
      ownControl = { main: requester, secondary: systemControl?.secondary ?? [], takeover: m.param2 === 1 };
    }
    ack(mavlink20.MAV_RESULT_ACCEPTED, RULES.controlGranted);
    io.send('CONTROL_STATUS', statusFields(ownControl ?? { main: 0, secondary: [], takeover: true }, false), RULES.controlGranted);
  };

  const operationRequest = (m: any) => {
    const request = named(m) as Fields & { operation: any; time_basis: string };
    const source = { system: m._header.srcSystem, component: m._header.srcComponent };
    const fn = find(request.payload_id as number, request.function_id as number);
    const verdict = processRequest(request, source, {
      systemId: decl.systemId, componentId: decl.componentId, nowMs: io.now, records,
      clock: clk, control: control(),
      lookup: () => fn && {
        traits: fn.traits, instanceEpoch: epochs.get(fn.p.payloadId)!, descriptorRevision,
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
        return status(fn, { ...op, record: verdict.record }, { stage: 'REJECTED', result: verdict.result, ...(verdict.result === 'NOT_IN_CONTROL' && { rule: RULES.notInControl }) });
      case 'check-condition':
        return fn!.ops.request({ ...op, record: verdict.record, stop: verdict.stop });
    }
  };

  /** Gives the function a fresh set of operations; those of the one before are cut off, whatever their Device still does. */
  const connect = (fn: Fn, state?: State) => {
    const ops = functionOperations(fn.traits, fn.behaviour, io.after, {
      status: (op, e) => fn.ops === ops && status(fn, op, e),
      changed: () => fn.ops === ops && changed(fn),
      unitsChanged: () => fn.ops === ops && reportResource(fn, RULES.resourceChange),
      device: (name, operation, fromDevice) => fn.ops === ops
        && io.device(name, { payload_id: fn.p.payloadId, function_id: fn.f.functionId, operation }, RULES.device, fromDevice),
    }, state);
    fn.ops = ops;
    fn.generation++; // ends the renewals of the one before
    fn.seq = 0;
    fn.resourceSeq = 0;
    fn.kept = keptCurrent(ops.fn.state, fn.traits);
    fn.renewUntil = fn.kept ? Infinity : -1;
  };

  /** The reporting process restarts: it keeps the Device's state, and loses its records, its rules and every outstanding request. */
  const restart = () => {
    managerEpoch++;
    reportSequence = 0;
    restarted = true;
    down = true;
    retired.clear();
    records.clear();
    for (const p of payloads) epochs.set(p.payloadId, ++lastEpoch);
    revision = 1; // a new manager epoch starts the catalogue revision again (PM #runtime-changes)
    publish();
    for (const fn of functions) {
      const { fn: { health }, units } = fn.ops;
      connect(fn, fn.ops.resting());
      fn.ops.fn.health = health;
      if (units) Object.assign(fn.ops.units!, units); // the units are the Device's, and outlast the reporting process
    }
    queries.discard(); // a restart may discard rules; this one always does
    Object.assign(clk, managerClock(decl.clock, io.now)); // a monotonic clock starts again; everything holding clk sees it
    io.after(STARTUP_MS, () => {
      down = false;
      catalogueStatus(RULES.restart);
      for (const fn of functions) payloadInfo(fn, RULES.restart);
      for (const fn of functions) reportState(fn, RULES.restart);
    });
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
    functions: () => functions.map(({ p, f, ops, traits }) => ({
      payloadId: p.payloadId, functionId: f.functionId, ...(ops.units && traits.flags.has('RESOURCE') ? { resourceId: f.functionId } : {}),
    })),
    after: (ms, action) => io.after(ms, action),
    ack,
    report(message, target, rule, correlation) {
      const fn = target && find(target.payloadId, target.functionId)!;
      if (message === 'PAYLOAD_STATE') return reportState(fn!, rule);
      if (message === 'PAYLOAD_INFO') return payloadInfo(fn!, rule);
      if (message === 'PAYLOAD_RESOURCE') return reportResource(fn!, rule);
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
    },
    start(own) {
      io = own;
      functions.forEach(setUp);
      io.after(STARTUP_MS, () => {
        heartbeat();
        catalogueStatus(RULES.announce);
        for (const fn of functions) payloadInfo(fn, RULES.announce);
      });
    },
    linkChanged: () => queries.capacityChanged(),
    change(c: InventoryChange) {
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
        return queries.capacityChanged();
      }
      const gone = functions.filter(({ p, f }) => p.payloadId === c.remove.payloadId && (c.remove.functionId === undefined || f.functionId === c.remove.functionId));
      for (const fn of gone) {
        fn.ops.fn.availability = 'NOT_PRESENT';
        fn.renewUntil = -1;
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

const hexBytes = (hex: string) => hex.match(/../g)!.map((b) => parseInt(b, 16));
