// The Payload Manager's fixed protocol behaviour. A Project only declares what it presents;
// a manager with a catalogue section is a Catalogue Payload Manager (catalogue.ts, ftp.ts),
// any other a Runtime-only Payload Manager. The rules live in their own modules:
// processing.ts (processing order), records.ts (request records and repeats), lifecycle.ts
// (lifecycle rules), operations.ts (step 13, stops, the Device's answers), device.ts (Device).
import { CATALOGUE_PATH, CATALOGUE_RULES, GENERAL_PATH, catalogueDocument, crc32, fileBytes, generalMetadata } from './catalogue.ts';
import { REPORT_UNCERTAINTY_USEC, utcUsec } from './clock.ts';
import { type Fields, endpoint, enumValue, named } from './codec.ts';
import type { Io, Party } from './engine.ts';
import { type State, keptCurrent, traitsOf } from './lifecycle.ts';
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
/** PAYLOAD_STATE validity, and its renewal at intervals of at most half of it, as GP's Non-Safe State Kept Current draws them. */
export const VALID_MS = 3000;
export const RENEW_MS = 1000;

const short = (prefix: string, name: string) => name.slice(prefix.length);

export function payloadManager(decl: PayloadManagerDecl, behaviours: DeviceBehaviour[] = []): Party {
  const managerEpoch = 1n; // first power-on; a restart (ticket 08) takes a new one
  let reportSequence = 0;
  let io: Io; // the manager's own Io, from start()
  const clock = () => ({ observation_time_usec: utcUsec(io.now), time_basis: mavlink20.PAYLOAD_TIME_BASIS_UNIX_UTC });
  const ids = { original_system_id: decl.systemId, original_component_id: decl.componentId };

  const heartbeat = () => {
    io.send('HEARTBEAT', {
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
  const publish = () => { if (decl.catalogue) catalogue = fileBytes(catalogueDocument(decl, payloads, revision)); };
  publish();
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

  const instanceEpoch = 1n; // first instance of every payload; a hot-swap (ticket 08) takes a new one
  const descriptorRevision = 1;
  const records = recordStore();

  // Each function: its declaration, its operations (from start()), and its PAYLOAD_STATE renewal.
  const track = (p: PayloadDecl) => p.functions.map((f) => ({
    p, f, traits: traitsOf(f.capabilityFlags, f.activationPattern),
    behaviour: behaviours.find((b) => b.manager === decl.id && b.payloadId === p.payloadId && b.functionId === f.functionId),
    ops: undefined as unknown as ReturnType<typeof functionOperations>,
    seq: 0, generation: 0, renewUntil: -1, kept: false,
  }));
  const functions = payloads.flatMap(track);
  type Fn = (typeof functions)[number];
  const setUp = (fn: Fn) => {
    fn.ops = functionOperations(fn.traits, fn.behaviour, io.after, { status: (op, e) => status(fn, op, e), changed: () => changed(fn) });
    fn.kept = keptCurrent(fn.ops.fn.state, fn.traits);
    fn.renewUntil = fn.kept ? Infinity : -1;
    for (const ev of fn.behaviour?.events ?? []) {
      io.after(ev.atMs, () => fn.ops.event(short('PAYLOAD_ACTIVATION_STATE_', ev.activationState) as State, short('PAYLOAD_CHANGE_SOURCE_', ev.changeSource)));
    }
  };
  const find = (payloadId: number, functionId: number) => functions.find(({ p, f }) => p.payloadId === payloadId && f.functionId === functionId);

  const payloadInfo = ({ p, f }: Fn, rule: Rule) =>
    io.send('PAYLOAD_INFO', {
      ...clock(), instance_epoch: instanceEpoch, descriptor_revision: descriptorRevision,
      capability_flags: f.capabilityFlags.reduce((bits, flag) => bits | enumValue(flag), 0),
      payload_id: p.payloadId, function_id: f.functionId, function_type: enumValue(f.type), ...ids,
      payload_category: enumValue(p.category), activation_pattern: enumValue(f.activationPattern),
      payload_label: p.label, function_label: f.label,
    }, rule);

  /** One new PAYLOAD_STATE observation, renewed while the rules keep it current. */
  const reportState = (fn: Fn, rule: Rule) => {
    const s = fn.ops.fn;
    io.send('PAYLOAD_STATE', {
      ...clock(), instance_epoch: instanceEpoch, report_sequence: ++fn.seq, valid_for_msec: VALID_MS,
      time_uncertainty_usec: REPORT_UNCERTAINTY_USEC, payload_id: fn.p.payloadId, function_id: fn.f.functionId, ...ids,
      availability: s.availability, activation_state: s.state, health: s.health, data_quality: 'NOT_APPLICABLE',
      change_source: s.changeSource, change_requester_system_id: s.changeRequester.system, change_requester_component_id: s.changeRequester.component,
      // shortcut: a self-activating function reports UNKNOWN; ticket 10 brings its self_activation.
      self_activation: fn.traits.flags.has('SELF_ACTIVATING') ? 'UNKNOWN' : 'DISABLED',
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

  const status = (fn: Fn | undefined, op: Op, e: Ending) => {
    const r = op.request;
    const fields: Fields = {
      result_time_usec: utcUsec(io.now), requested_instance_epoch: r.instance_epoch, current_instance_epoch: fn ? instanceEpoch : 0n,
      request_id: r.request_id, session_id: r.session_id, descriptor_revision: r.descriptor_revision,
      payload_id: r.payload_id, function_id: r.function_id, profile_version: r.profile_version,
      action_id: r.action_id, property_id: r.property_id, binding_id: r.binding_id,
      responder_system_id: decl.systemId, responder_component_id: decl.componentId, time_basis: 'UNIX_UTC',
      operation: r.operation, stage: e.stage, result: e.result, progress_pct: 255,
      requester_system_id: r.requester_system_id, requester_component_id: r.requester_component_id,
      preempting_system_id: e.preempting?.system ?? 0, preempting_component_id: e.preempting?.component ?? 0,
      preempting_change_source: e.preempting?.source ?? 'UNKNOWN',
    };
    if (op.record) {
      op.record.status = fields;
      if (!['RECEIVED', 'ACCEPTED', 'EXECUTING', 'CANCELLING'].includes(e.stage)) op.record.finalMs ??= io.now;
    }
    send(fields, op.source, e.rule ?? ruleFor(e, op));
  };
  /** A status goes to the packet source of the request it answers. */
  const send = (fields: Fields, to: Op['source'], rule: Rule) =>
    io.send('PAYLOAD_OPERATION_STATUS', { ...fields, target_system: to.system, target_component: to.component }, rule);

  const operationRequest = (m: any) => {
    const request = named(m) as Fields & { operation: any; time_basis: string };
    const source = { system: m._header.srcSystem, component: m._header.srcComponent };
    const fn = find(request.payload_id as number, request.function_id as number);
    const verdict = processRequest(request, source, {
      systemId: decl.systemId, componentId: decl.componentId, nowMs: io.now, records,
      lookup: () => fn && { traits: fn.traits, instanceEpoch, descriptorRevision },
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
        return status(fn, { ...op, record: verdict.record }, { stage: 'REJECTED', result: verdict.result });
      case 'check-condition':
        return fn!.ops.request({ ...op, record: verdict.record, stop: verdict.stop });
    }
  };

  /** The COMMAND_LONG being answered. */
  let asked: any;
  const ack = (result: number, rule: Rule) => {
    const { srcSystem, srcComponent } = asked._header;
    io.send('COMMAND_ACK', { command: asked.command, result, target_system: srcSystem, target_component: srcComponent }, rule);
  };
  // shortcut: one output path, the Connector; a Router (ticket 12) adds paths of its own.
  const queries = streams({
    now: () => io.now,
    bitsPerSecond: () => io.bitsPerSecond,
    functions: () => functions.map(({ p, f }) => ({ payloadId: p.payloadId, functionId: f.functionId })),
    after: (ms, action) => io.after(ms, action),
    ack,
    report(message, target, rule, correlation) {
      const fn = target && find(target.payloadId, target.functionId)!;
      if (message === 'PAYLOAD_STATE') return reportState(fn!, rule);
      if (message === 'PAYLOAD_INFO') return payloadInfo(fn!, rule);
      const { srcSystem, srcComponent } = asked._header;
      catalogueStatus(rule, correlation && {
        ...correlation, requester_system_id: srcSystem, requester_component_id: srcComponent, target_system: srcSystem, target_component: srcComponent,
      });
    },
    statustext: (text, rule) => io.send('STATUSTEXT', { severity: mavlink20.MAV_SEVERITY_NOTICE, text }, rule),
  });

  return {
    id: decl.id, name: decl.name, role: 'Payload Manager', tx: endpoint(decl.systemId, decl.componentId),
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
        // shortcut: an attached payload's instance epoch is 1, like every other; ticket 08 brings instance epochs that grow.
        const attached = structuredClone(c.attach);
        payloads.push(attached);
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
      if (m._name === 'PAYLOAD_OPERATION_REQUEST') return operationRequest(m);
      if (ftp(m, io)) return;
      if (m._name !== 'COMMAND_LONG' || m.target_system !== decl.systemId || m.target_component !== decl.componentId) return;
      asked = m;
      if (decl.catalogue && m.command === mavlink20.MAV_CMD_REQUEST_MESSAGE && m.param1 === mavlink20.MAVLINK_MSG_ID_COMPONENT_METADATA) {
        ack(mavlink20.MAV_RESULT_ACCEPTED, CATALOGUE_RULES.metadata);
        return io.send('COMPONENT_METADATA', { time_boot_ms: io.now, file_crc: crc32(general), uri: `mftp://${GENERAL_PATH}` }, CATALOGUE_RULES.metadata);
      }
      queries.command(m);
    },
  };
}

/** The rule behind a status that names none. */
function ruleFor(e: Ending, op: Op): Rule {
  if (e.result === 'PREEMPTED') return RULES.preempted;
  if (e.result === 'WRONG_STATE') return RULES.lifecycle;
  if (e.stage === 'REJECTED') return RULES.processingOrder;
  return op.stop ? RULES.stop : RULES.operation;
}

const hexBytes = (hex: string) => hex.match(/../g)!.map((b) => parseInt(b, 16));
