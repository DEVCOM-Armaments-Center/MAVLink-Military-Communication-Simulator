// The block vocabulary, and the conversion between a Blockly workspace and the Project JSON.
// Blocks are another view of the same Project fields the forms edit: Device Behaviours and the
// Project's Scenarios. No block names a Payload Manager's or Client's declarations or rules, and
// fromBlocks writes only those two fields, so blocks cannot change the protocol the parties follow.
import type { ClientAction, ConnectorFault, DeviceBehaviour, Direction, Project, Scenario } from './project.ts';

type Block = { type: string; fields?: Record<string, unknown>; inputs?: Record<string, { block: Block }>; next?: { block: Block }; data?: string; x?: number; y?: number; [k: string]: unknown };
export type WorkspaceState = { blocks?: { languageVersion: number; blocks: Block[] } };

const OPERATIONS = ['ARM', 'DISARM', 'ACTIVATE', 'DEACTIVATE', 'RESET', 'RUN_SELF_TEST'].map((o) => [o.replace(/_/g, ' '), `PAYLOAD_OPERATION_${o}`]);
const seconds = (name: string) => ({ type: 'field_number', name, value: 0, min: 0, precision: 0.001 });
const id = (name: string, value: number) => ({ type: 'field_number', name, value, min: 1, max: 65534, precision: 1 });
const dropdown = (name: string, options: string[][]) => ({ type: 'field_dropdown', name, options });

const STATES = ['DISARMED', 'ARMING', 'ARMED', 'ACTIVATING', 'ACTIVE', 'INACTIVE', 'DEACTIVATING', 'COMPLETED', 'UNKNOWN'].map((v) => [v, `PAYLOAD_ACTIVATION_STATE_${v}`]);
const SOURCES = [['the function', 'PAYLOAD_CHANGE_SOURCE_FUNCTION'], ['external input', 'PAYLOAD_CHANGE_SOURCE_EXTERNAL_INPUT'], ['policy', 'PAYLOAD_CHANGE_SOURCE_POLICY']];
const client = { type: 'field_input', name: 'CLIENT', text: 'gcs' };
const message = { type: 'field_input', name: 'MESSAGE', text: '' };
const count = { type: 'field_number', name: 'COUNT', value: 1, min: 1, precision: 1 };
// 'both' is the default and is written as an absent direction.
const direction = dropdown('DIRECTION', [['both ways', 'default'], ['uplink', 'uplink'], ['downlink', 'downlink']]);
const selector = (name: string) => ({ type: 'field_number', name, value: 0, min: 0, max: 65534, precision: 1 });
const selectors = [selector('PAYLOAD'), selector('FUNCTION'), selector('RECORD')];
const DEVICE = 260;
const OPERATOR = 210;
const FAULT = 10;
const SCENARIO = 60;
/** Blockly block definitions (JSON), registered by the page and the dev test. */
export const BLOCKS = [
  {
    type: 'device', colour: DEVICE, tooltip: 'How the Device behind one function answers, and what it does by itself.',
    message0: 'Device behind manager %1 payload %2 function %3', args0: [{ type: 'field_input', name: 'MANAGER', text: 'manager' }, id('PAYLOAD', 1), id('FUNCTION', 1)],
    message1: '%1', args1: [{ type: 'input_statement', name: 'DO', check: 'device' }],
    previousStatement: 'behaviour', nextStatement: 'behaviour',
  },
  {
    type: 'device_operation', colour: DEVICE, tooltip: 'An operation not scripted takes 0.5 s and succeeds.',
    message0: 'when %1 is requested, wait %2 s, it %3',
    args0: [dropdown('OPERATION', OPERATIONS), seconds('SECONDS'), dropdown('OUTCOME', [['succeeds', 'succeeds'], ['fails', 'fails'], ['faults', 'faults']])],
    previousStatement: 'device', nextStatement: 'device',
  },
  {
    type: 'device_unit_fate', colour: DEVICE, tooltip: 'For a SINGLE or MULTIPLE function scripted to fail or fault on ACTIVATE. Without this block the unit is kept; an ACTIVATE that succeeds always spends it.',
    message0: 'if ACTIVATE does not succeed, its unit is %1', args0: [dropdown('UNIT', [['spent', 'spent'], ['kept', 'reusable'], ['unknown', 'unknown']])],
    previousStatement: 'device', nextStatement: 'device',
  },
  {
    type: 'device_event', colour: DEVICE, tooltip: 'The function changes state without a request.',
    message0: 'at %1 s, it becomes %2 by %3', args0: [seconds('SECONDS'), dropdown('STATE', STATES), dropdown('SOURCE', SOURCES)],
    previousStatement: 'device', nextStatement: 'device',
  },
  {
    type: 'device_health', colour: DEVICE, tooltip: 'The Device reports a change of its health, such as a fault appearing.',
    message0: 'at %1 s, its health becomes %2', args0: [seconds('SECONDS'), dropdown('HEALTH', ['NOMINAL', 'DEGRADED', 'FAULT', 'UNKNOWN'].map((h) => [h, `PAYLOAD_HEALTH_${h}`]))],
    previousStatement: 'device', nextStatement: 'device',
  },
  {
    type: 'device_profile_event', colour: DEVICE, tooltip: 'The Device triggers a profile event; the Payload Manager sends it as EVENT when a bound profile binds it to the events service. Its data is kept as entered in the JSON.',
    message0: 'at %1 s, it triggers profile event %2', args0: [seconds('SECONDS'), { type: 'field_input', name: 'EVENT', text: 'event' }],
    previousStatement: 'device', nextStatement: 'device',
  },
  {
    type: 'device_inhibition', colour: DEVICE, tooltip: 'An inhibition source the catalogue lists for the function sets or clears; every one starts CLEAR.',
    message0: 'at %1 s, inhibition %2 becomes %3', args0: [seconds('SECONDS'), id('INHIBIT', 1), dropdown('STATE', ['ACTIVE', 'CLEAR', 'UNKNOWN', 'FAULT'].map((v) => [v, `PAYLOAD_INHIBIT_STATE_${v}`]))],
    previousStatement: 'device', nextStatement: 'device',
  },
  {
    type: 'device_units', colour: DEVICE, tooltip: 'The units behind a SINGLE or MULTIPLE function; one unit is one future activation.',
    message0: 'it holds %1 units', args0: [{ type: 'field_number', name: 'CAPACITY', value: 1, min: 1, precision: 1 }],
    message1: '%1', args1: [{ type: 'input_statement', name: 'EVENTS', check: 'unit' }],
    previousStatement: 'device', nextStatement: 'device',
  },
  {
    type: 'device_unit_event', colour: DEVICE, tooltip: 'The units change without a request; a replenishment also clears a fault.',
    message0: 'at %1 s, %2 by %3', args0: [seconds('SECONDS'), dropdown('CHANGE', [['a unit is spent', 'unit-spent'], ['it is replenished', 'replenished']]), dropdown('SOURCE', SOURCES)],
    previousStatement: 'unit', nextStatement: 'unit',
  },
  {
    type: 'scenario', colour: SCENARIO, tooltip: 'A Scenario kept in the Project; choose it under Run.',
    message0: 'Scenario %1 runs for %2 s', args0: [{ type: 'field_input', name: 'NAME', text: 'My Scenario' }, { ...seconds('SECONDS'), value: 30 }],
    message1: 'operators %1', args1: [{ type: 'input_statement', name: 'OPERATORS', check: 'operator' }],
    message2: 'Connector %1', args2: [{ type: 'input_statement', name: 'CONNECTOR', check: 'fault' }],
    message3: 'Device %1', args3: [{ type: 'input_statement', name: 'DEVICE', check: 'behaviour' }],
  },
  {
    type: 'operator_request', colour: OPERATOR, tooltip: 'The operator requests a generic operation.',
    message0: 'at %1 s, %2 requests %3 of payload %4 function %5', args0: [seconds('SECONDS'), client, dropdown('OPERATION', OPERATIONS), id('PAYLOAD', 1), id('FUNCTION', 1)],
    previousStatement: 'operator', nextStatement: 'operator',
  },
  {
    type: 'operator_resend', colour: OPERATOR, tooltip: 'The operator resends an earlier request unchanged.',
    message0: 'at %1 s, %2 resends request %3', args0: [seconds('SECONDS'), client, { type: 'field_number', name: 'REQUEST', value: 1, min: 1, precision: 1 }],
    previousStatement: 'operator', nextStatement: 'operator',
  },
  {
    type: 'operator_control', colour: OPERATOR, tooltip: 'The operator chooses to request or release control of the Payload Manager with MAV_CMD_REQUEST_OPERATOR_CONTROL. A Client never does either by itself.',
    message0: 'at %1 s, %2 %3 control of the Payload Manager', args0: [seconds('SECONDS'), client, dropdown('CONTROL', [['requests', 'request'], ['releases', 'release']])],
    previousStatement: 'operator', nextStatement: 'operator',
  },
  {
    type: 'operator_cancel', colour: OPERATOR, tooltip: 'The operator chooses to stop an earlier request by cancelling it.',
    message0: 'at %1 s, %2 cancels request %3', args0: [seconds('SECONDS'), client, { type: 'field_number', name: 'REQUEST', value: 1, min: 1, precision: 1 }],
    previousStatement: 'operator', nextStatement: 'operator',
  },
  {
    type: 'operator_profile', colour: OPERATOR, tooltip: 'A request under the function\'s capability profile. Its input, if any, is edited in the form.',
    message0: 'at %1 s, %2 %3 %4 of payload %5 function %6',
    args0: [seconds('SECONDS'), client, dropdown('KIND', [['invokes action', 'action'], ['reads property', 'read'], ['writes property', 'write']]), id('ID', 1), id('PAYLOAD', 1), id('FUNCTION', 1)],
    previousStatement: 'operator', nextStatement: 'operator',
  },
  {
    type: 'operator_query', colour: OPERATOR, tooltip: 'MAV_CMD_REQUEST_MESSAGE: reports once. A selector of 0 selects every entry.',
    message0: 'at %1 s, %2 asks once for %3 payload %4 function %5 record %6', args0: [seconds('SECONDS'), client, message, ...selectors],
    previousStatement: 'operator', nextStatement: 'operator',
  },
  {
    type: 'operator_interval', colour: OPERATOR, tooltip: 'MAV_CMD_SET_MESSAGE_INTERVAL: a positive interval schedules, -1 removes the rule, 0 restores the default. A selector of 0 selects every entry.',
    message0: 'at %1 s, %2 asks for %3 every %4 µs payload %5 function %6 record %7',
    args0: [seconds('SECONDS'), client, message, { type: 'field_number', name: 'INTERVAL', value: 1000000, min: -1, precision: 1 }, ...selectors],
    previousStatement: 'operator', nextStatement: 'operator',
  },
  {
    type: 'fault_message', colour: FAULT, tooltip: 'Acts on the next matching messages; an empty name matches any message.',
    message0: 'at %1 s, %2 the next %3 %4 sent %5', args0: [seconds('SECONDS'), dropdown('FAULT', [['drop', 'drop'], ['duplicate', 'duplicate']]), count, message, direction],
    previousStatement: 'fault', nextStatement: 'fault',
  },
  {
    type: 'fault_delay', colour: FAULT, tooltip: 'Holds the message and everything its sender sends after it, so nothing is reordered.',
    message0: 'at %1 s, delay the next %2 %3 sent %4 by %5 s', args0: [seconds('SECONDS'), count, message, direction, { ...seconds('HOLD'), value: 1, min: 0.001 }],
    previousStatement: 'fault', nextStatement: 'fault',
  },
  {
    type: 'fault_link', colour: FAULT, tooltip: 'The link stops or starts carrying messages.',
    message0: 'at %1 s, the link goes %2 %3', args0: [seconds('SECONDS'), dropdown('FAULT', [['down', 'link-down'], ['up', 'link-up']]), direction],
    previousStatement: 'fault', nextStatement: 'fault',
  },
  {
    type: 'fault_restart', colour: FAULT, tooltip: 'The Payload Manager restarts under a new manager epoch.',
    message0: 'at %1 s, manager %2 restarts', args0: [seconds('SECONDS'), { type: 'field_input', name: 'MANAGER', text: 'manager' }],
    previousStatement: 'fault', nextStatement: 'fault',
  },
  {
    type: 'fault_hot_swap', colour: FAULT, tooltip: 'The payload is replaced under a new instance epoch.',
    message0: 'at %1 s, manager %2 swaps payload %3', args0: [seconds('SECONDS'), { type: 'field_input', name: 'MANAGER', text: 'manager' }, id('PAYLOAD', 1)],
    previousStatement: 'fault', nextStatement: 'fault',
  },
];

const chain = (blocks: Block[]) => blocks.reduceRight<{ block: Block } | undefined>((next, b) => ({ block: next ? { ...b, next } : b }), undefined);
const unchain = (link?: { block: Block }) => {
  const out: Block[] = [];
  for (let at = link; at; at = at.block.next) out.push(at.block);
  return out;
};
const inputs = (all: Record<string, { block: Block } | undefined>) => {
  const present = Object.entries(all).filter(([, v]) => v);
  return present.length ? { inputs: Object.fromEntries(present) as Record<string, { block: Block }> } : {};
};
const ms = (s: unknown) => Math.round(Number(s) * 1000);
/** The keys blocks do not show, kept on the block so that nothing is lost. */
const rest = (o: object, shown: string[]) => {
  const r = Object.fromEntries(Object.entries(o).filter(([k]) => !shown.includes(k)));
  return Object.keys(r).length ? { data: JSON.stringify(r) } : {};
};
const restOf = (b: Block) => (b.data ? JSON.parse(b.data) : {});

const deviceBlock = (d: DeviceBehaviour): Block => ({
  type: 'device', ...rest(d, ['manager', 'payloadId', 'functionId', 'operations', 'events', 'resource', 'inhibitions']),
  fields: { MANAGER: d.manager, PAYLOAD: d.payloadId, FUNCTION: d.functionId },
  ...inputs({
    DO: chain([
      ...Object.entries(d.operations ?? {}).flatMap(([op, o]) => [
        { type: 'device_operation', fields: { OPERATION: op, SECONDS: o.durationMs / 1000, OUTCOME: o.outcome } },
        ...(o.unit ? [{ type: 'device_unit_fate', fields: { UNIT: o.unit } }] : []),
      ]),
      ...(d.events ?? []).map((e) => (e.activationState
        ? { type: 'device_event', ...rest(e, ['atMs', 'activationState', 'changeSource']), fields: { SECONDS: e.atMs / 1000, STATE: e.activationState, SOURCE: e.changeSource } }
        : e.health ? { type: 'device_health', ...rest(e, ['atMs', 'health']), fields: { SECONDS: e.atMs / 1000, HEALTH: e.health } }
          : { type: 'device_profile_event', ...rest({ ...e, profileEvent: { ...e.profileEvent, eventId: undefined } }, ['atMs']), fields: { SECONDS: e.atMs / 1000, EVENT: e.profileEvent!.eventId } })),
      ...(d.inhibitions ?? []).map((i) => ({ type: 'device_inhibition', ...rest(i, ['atMs', 'inhibitId', 'inhibitState']), fields: { SECONDS: i.atMs / 1000, INHIBIT: i.inhibitId, STATE: i.inhibitState } })),
      ...(d.resource ? [{
        type: 'device_units', fields: { CAPACITY: d.resource.capacity }, ...rest(d.resource, ['capacity', 'events']),
        ...inputs({ EVENTS: chain((d.resource.events ?? []).map((e) => ({ type: 'device_unit_event', fields: { SECONDS: e.atMs / 1000, CHANGE: e.change, SOURCE: e.changeSource } }))) }),
      }] : []),
    ]),
  }),
});

function deviceOf(b: Block): DeviceBehaviour {
  const f = b.fields!;
  const d: DeviceBehaviour = { manager: String(f.MANAGER), payloadId: Number(f.PAYLOAD), functionId: Number(f.FUNCTION) };
  const operations: NonNullable<DeviceBehaviour['operations']> = {};
  const events: NonNullable<DeviceBehaviour['events']> = [];
  const inhibitions: NonNullable<DeviceBehaviour['inhibitions']> = [];
  for (const s of unchain(b.inputs?.DO)) {
    const g = s.fields!;
    if (s.type === 'device_operation') operations[String(g.OPERATION)] = { durationMs: ms(g.SECONDS), outcome: g.OUTCOME as any };
    const activate = operations.PAYLOAD_OPERATION_ACTIVATE;
    if (s.type === 'device_unit_fate' && activate) activate.unit = g.UNIT as any; // shortcut: ignored without an ACTIVATE block; warn on the block if visitors trip on it
    if (s.type === 'device_event') events.push({ atMs: ms(g.SECONDS), activationState: String(g.STATE), changeSource: g.SOURCE as any, ...restOf(s) });
    if (s.type === 'device_health') events.push({ atMs: ms(g.SECONDS), health: String(g.HEALTH), ...restOf(s) });
    if (s.type === 'device_profile_event') {
      const { profileEvent, ...more } = restOf(s);
      events.push({ atMs: ms(g.SECONDS), profileEvent: { eventId: String(g.EVENT), ...profileEvent }, ...more });
    }
    if (s.type === 'device_inhibition') inhibitions.push({ atMs: ms(g.SECONDS), inhibitId: Number(g.INHIBIT), inhibitState: String(g.STATE), ...restOf(s) });
    if (s.type === 'device_units') {
      const unitEvents = unchain(s.inputs?.EVENTS).map((e) => ({ atMs: ms(e.fields!.SECONDS), change: e.fields!.CHANGE as any, changeSource: e.fields!.SOURCE as any }));
      d.resource = { capacity: Number(g.CAPACITY), ...(unitEvents.length ? { events: unitEvents } : {}), ...restOf(s) };
    }
  }
  const resource = d.resource;
  delete d.resource; // keep the schema's key order
  return { ...d, ...(Object.keys(operations).length ? { operations } : {}), ...(events.length ? { events } : {}), ...(resource ? { resource } : {}), ...(inhibitions.length ? { inhibitions } : {}), ...restOf(b) };
}

const at = (o: { atMs: number }) => ({ SECONDS: o.atMs / 1000 });
const omit = (o: Record<string, unknown>, defaults: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([k, v]) => v !== undefined && v !== defaults[k]));

const actionBlock = (a: ClientAction): Block => ({ ...actionFields(a), ...rest(a, ['atMs', 'client', 'operation', 'profile', 'payloadId', 'functionId', 'resend', 'cancel', 'command', 'control']) });
function actionFields(a: ClientAction): Block {
  const base = { ...at(a), CLIENT: a.client };
  if ('operation' in a) return { type: 'operator_request', fields: { ...base, OPERATION: a.operation, PAYLOAD: a.payloadId, FUNCTION: a.functionId } };
  if ('resend' in a) return { type: 'operator_resend', fields: { ...base, REQUEST: a.resend } };
  if ('cancel' in a) return { type: 'operator_cancel', fields: { ...base, REQUEST: a.cancel } };
  if ('control' in a) return { type: 'operator_control', fields: { ...base, CONTROL: a.control } };
  if ('profile' in a) {
    const kind = (['action', 'read', 'write'] as const).find((k) => k in a.profile)!;
    const { [kind]: idOf, ...input } = a.profile as Record<string, unknown>; // the input is kept on the block
    return { type: 'operator_profile', ...(Object.keys(input).length ? { data: JSON.stringify({ profile: input }) } : {}), fields: { ...base, KIND: kind, ID: idOf, PAYLOAD: a.payloadId, FUNCTION: a.functionId } };
  }
  const c = a.command;
  const sel = { MESSAGE: c.message, PAYLOAD: c.payloadId ?? 0, FUNCTION: c.functionId ?? 0, RECORD: c.recordId ?? 0 };
  return c.name === 'MAV_CMD_REQUEST_MESSAGE' ? { type: 'operator_query', fields: { ...base, ...sel } } : { type: 'operator_interval', fields: { ...base, ...sel, INTERVAL: c.intervalUs ?? 0 } };
}
const actionOf = (b: Block): ClientAction | undefined => {
  const a = actionFrom(b);
  const { profile: _, ...kept } = restOf(b);
  return a && { ...a, ...kept };
};
function actionFrom(b: Block): ClientAction | undefined {
  const f = b.fields!;
  const base = { atMs: ms(f.SECONDS), client: String(f.CLIENT) };
  const sel = () => omit({ payloadId: f.PAYLOAD, functionId: f.FUNCTION, recordId: f.RECORD }, { payloadId: 0, functionId: 0, recordId: 0 });
  if (b.type === 'operator_request') return { ...base, operation: String(f.OPERATION), payloadId: Number(f.PAYLOAD), functionId: Number(f.FUNCTION) };
  if (b.type === 'operator_resend') return { ...base, resend: Number(f.REQUEST) };
  if (b.type === 'operator_cancel') return { ...base, cancel: Number(f.REQUEST) };
  if (b.type === 'operator_control') return { ...base, control: f.CONTROL as 'request' | 'release' };
  if (b.type === 'operator_profile') return { ...base, profile: { [String(f.KIND)]: Number(f.ID), ...restOf(b).profile } as any, payloadId: Number(f.PAYLOAD), functionId: Number(f.FUNCTION) };
  if (b.type === 'operator_query') return { ...base, command: { name: 'MAV_CMD_REQUEST_MESSAGE', message: String(f.MESSAGE), ...sel() } };
  if (b.type === 'operator_interval') return { ...base, command: { name: 'MAV_CMD_SET_MESSAGE_INTERVAL', message: String(f.MESSAGE), intervalUs: Number(f.INTERVAL), ...sel() } };
}

function faultBlock(c: ConnectorFault): Block {
  const f = c as any;
  const match = { COUNT: f.count ?? 1, MESSAGE: f.message ?? '', DIRECTION: f.direction === 'both' ? 'default' : (f.direction ?? 'default') };
  const kept = rest(c, ['atMs', 'fault', 'direction', 'message', 'count', 'delayMs', 'manager', 'payloadId']); // a fields match is kept as it is
  if (c.fault === 'drop' || c.fault === 'duplicate') return { type: 'fault_message', ...kept, fields: { ...at(c), FAULT: c.fault, ...match } };
  if (c.fault === 'delay') return { type: 'fault_delay', ...kept, fields: { ...at(c), ...match, HOLD: (f.delayMs ?? 1000) / 1000 } };
  if (c.fault === 'link-down' || c.fault === 'link-up') return { type: 'fault_link', ...kept, fields: { ...at(c), FAULT: c.fault, DIRECTION: match.DIRECTION } };
  if (c.fault === 'restart') return { type: 'fault_restart', ...kept, fields: { ...at(c), MANAGER: c.manager } };
  return { type: 'fault_hot_swap', ...kept, fields: { ...at(c), MANAGER: f.manager, PAYLOAD: f.payloadId } };
}
function faultOf(b: Block): ConnectorFault | undefined {
  const f = b.fields!;
  const atMs = ms(f.SECONDS);
  const dir = f.DIRECTION === 'default' ? {} : { direction: f.DIRECTION as Direction };
  const match = { ...dir, ...omit({ message: f.MESSAGE, count: Number(f.COUNT) }, { message: '', count: 1 }) };
  const fault = (() => {
    if (b.type === 'fault_message') return { atMs, fault: f.FAULT, ...match };
    if (b.type === 'fault_delay') return { atMs, fault: 'delay', ...match, ...omit({ delayMs: ms(f.HOLD) }, { delayMs: 1000 }) };
    if (b.type === 'fault_link') return { atMs, fault: f.FAULT, ...dir };
    if (b.type === 'fault_restart') return { atMs, fault: 'restart', manager: String(f.MANAGER) };
    if (b.type === 'fault_hot_swap') return { atMs, fault: 'hot-swap', manager: String(f.MANAGER), payloadId: Number(f.PAYLOAD) };
  })();
  return fault && ({ ...fault, ...restOf(b) } as ConnectorFault);
}

const scenarioBlock = (s: Scenario): Block => ({
  type: 'scenario', ...rest(s, ['name', 'untilMs', 'actions', 'faults', 'deviceBehaviours']),
  fields: { NAME: s.name, SECONDS: s.untilMs / 1000 },
  ...inputs({ OPERATORS: chain((s.actions ?? []).map(actionBlock)), CONNECTOR: chain((s.faults ?? []).map(faultBlock)), DEVICE: chain((s.deviceBehaviours ?? []).map(deviceBlock)) }),
});
function scenarioOf(b: Block): Scenario {
  const list = <T>(input: string, of: (b: Block) => T | undefined) => {
    const items = unchain(b.inputs?.[input]).map(of).filter((x): x is T => x !== undefined);
    return items.length ? items : undefined;
  };
  const s = { name: String(b.fields!.NAME), untilMs: ms(b.fields!.SECONDS), ...restOf(b), actions: list('OPERATORS', actionOf), faults: list('CONNECTOR', faultOf), deviceBehaviours: list('DEVICE', (d) => (d.type === 'device' ? deviceOf(d) : undefined)) };
  return Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) as unknown as Scenario;
}

/** The workspace showing a Project's Device Behaviours and Scenarios. */
export function toBlocks(project: Project): WorkspaceState {
  const top: Block[] = [];
  const behaviours = chain((project.deviceBehaviours ?? []).map(deviceBlock));
  if (behaviours) top.push(behaviours.block);
  top.push(...(project.scenarios ?? []).map(scenarioBlock));
  return { blocks: { languageVersion: 0, blocks: top } };
}

/** The Project with its block-scripted fields taken from the workspace; every other field is kept as it was. */
export function fromBlocks(state: WorkspaceState, project: Project): Project {
  const next = { ...project };
  const behaviours = (state.blocks?.blocks ?? []).flatMap((b) => unchain({ block: b })).filter((b) => b.type === 'device').map(deviceOf);
  if (behaviours.length) next.deviceBehaviours = behaviours;
  else delete next.deviceBehaviours;
  const scenarios = (state.blocks?.blocks ?? []).filter((b) => b.type === 'scenario').map(scenarioOf);
  if (scenarios.length) next.scenarios = scenarios;
  else delete next.scenarios;
  return next;
}
