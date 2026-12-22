// The block vocabulary, and the conversion between a Blockly workspace and the Project JSON.
// Blocks nest the way the protocol's objects do: the Project holds Payload Managers, which hold
// Payloads, which hold Functions, which hold the Device Behaviour behind them. Clients and the
// Connector are their own top-level blocks, and each Scenario is a sequence of steps. A key a block
// does not show is kept on it (its data) and edited in its settings panel, so the blocks carry
// the whole Project: fromBlocks needs nothing else.
import schema from '../project.schema.json' with { type: 'json' };
import type { ClientAction, ClientDecl, ConnectorFault, DeviceBehaviour, Direction, FunctionDecl, PayloadDecl, PayloadManagerDecl, Project, Scenario } from './project.ts';

type Block = { type: string; id?: string; fields?: Record<string, unknown>; inputs?: Record<string, { block: Block }>; next?: { block: Block }; data?: string; x?: number; y?: number; [k: string]: unknown };
export type WorkspaceState = { blocks?: { languageVersion: number; blocks: Block[] } };

const OPERATIONS = ['ARM', 'DISARM', 'ACTIVATE', 'DEACTIVATE', 'RESET', 'RUN_SELF_TEST'].map((o) => [o.replace(/_/g, ' '), `PAYLOAD_OPERATION_${o}`]);
const seconds = (name: string) => ({ type: 'field_number', name, value: 0, min: 0, precision: 0.001 });
const id = (name: string, value: number) => ({ type: 'field_number', name, value, min: 1, max: 65534, precision: 1 });
const dropdown = (name: string, options: string[][]) => ({ type: 'field_dropdown', name, options });

const STATES = ['DISARMED', 'ARMING', 'ARMED', 'ACTIVATING', 'ACTIVE', 'INACTIVE', 'DEACTIVATING', 'COMPLETED', 'UNKNOWN'].map((v) => [v, `PAYLOAD_ACTIVATION_STATE_${v}`]);
const SOURCES = [['the function', 'PAYLOAD_CHANGE_SOURCE_FUNCTION'], ['a bound service', 'PAYLOAD_CHANGE_SOURCE_BOUND_SERVICE'], ['external input', 'PAYLOAD_CHANGE_SOURCE_EXTERNAL_INPUT'], ['policy', 'PAYLOAD_CHANGE_SOURCE_POLICY']];
const client = { type: 'field_input', name: 'CLIENT', text: 'gcs' };
const message = { type: 'field_input', name: 'MESSAGE', text: '' };
const count = { type: 'field_number', name: 'COUNT', value: 1, min: 1, precision: 1 };
// 'both' is the default and is written as an absent direction.
const direction = dropdown('DIRECTION', [['both ways', 'default'], ['uplink', 'uplink'], ['downlink', 'downlink']]);
const selector = (name: string) => ({ type: 'field_number', name, value: 0, min: 0, max: 65534, precision: 1 });
const selectors = [selector('PAYLOAD'), selector('FUNCTION'), selector('RECORD')];
const DEFS = schema.$defs as Record<string, any>;
/** A dropdown of a schema enum, each entry shown without the prefix all of them share. */
const enumOf = (name: string, values: string[]) => {
  const prefix = values.reduce((p, v) => { while (!v.startsWith(p)) p = p.slice(0, -1); return p; }, values[0]);
  const cut = prefix.slice(0, prefix.lastIndexOf('_') + 1).length;
  return dropdown(name, values.map((v) => [v.slice(cut).replace(/_/g, ' '), v]));
};
const text = (name: string, value = '') => ({ type: 'field_input', name, text: value });
const integer = (name: string, value: number, min: number, max: number) => ({ type: 'field_number', name, value, min, max, precision: 1 });
const identity = [integer('SYSTEM', 1, 1, 255), integer('COMPONENT', 1, 1, 255)];
const FLAGS: string[] = DEFS.function.properties.capabilityFlags.items.enum;
const flag = (f: string) => `FLAG_${f.slice('PAYLOAD_CAPABILITY_FLAGS_'.length)}`;
const checks = (names: string[]) => names.flatMap((n) => [n.replace(/_/g, ' '), { type: 'field_checkbox', name: flag(`PAYLOAD_CAPABILITY_FLAGS_${n}`), checked: false }]);
/** A message of %1 %2 … for a mixed list of words and fields. */
const line = (parts: (string | object)[]) => {
  let n = 0;
  return { message: parts.map((p) => (typeof p === 'string' ? p.replace(/%/g, '%%') : `%${++n}`)).join(' '), args: parts.filter((p) => typeof p !== 'string') };
};
// The capability flags, a row of checkboxes per kind.
const flagRows = [['generic operations', 'ARM', 'ACTIVATE', 'RESET', 'SELF_TEST'], ['stops', 'DISARM', 'DEACTIVATE'], ['reports', 'RESOURCE', 'INHIBIT', 'MEASUREMENT'], ['other', 'SELF_ACTIVATING', 'PROTECTIVE']]
  .map(([words, ...names]) => line([words, ...checks(names)]));
const PROJECT = 30;
const MANAGER = 160;
const PAYLOAD = 120;
const FUNCTION = 190;
const PARTY = 330;
const DEVICE = 260;
const OPERATOR = 210;
const FAULT = 10;
const SCENARIO = 60;
/** Blockly block definitions (JSON), registered by the block editor. */
export const BLOCKS = [
  {
    type: 'project', colour: PROJECT, tooltip: 'The Project block. Put the Payload Managers in this block. The description of the Project is in the settings of this block.',
    message0: 'Project %1', args0: [text('NAME', 'My Project')],
    message1: 'Payload Managers %1', args1: [{ type: 'input_statement', name: 'MANAGERS', check: 'manager' }],
  },
  {
    type: 'manager', colour: MANAGER, tooltip: 'A Payload Manager is the MAVLink component that presents payloads. Some features use a catalogue, for example INHIBIT, MEASUREMENT, a profile or a cancellable operation. The Payload Manager publishes a catalogue only when you select one of these features.',
    message0: 'Payload Manager %1 id %2', args0: [text('NAME', 'Payload Manager'), text('ID', 'manager')],
    message1: 'MAVLink system %1 component %2 (each 1 to 255)', args1: identity,
    message2: 'clock %1', args2: [dropdown('CLOCK', [['monotonic (default value)', 'default'], ['monotonic (set)', 'monotonic'], ['trusted UTC', 'trusted-utc']])],
    message3: 'Payloads %1', args3: [{ type: 'input_statement', name: 'PAYLOADS', check: 'payload' }],
    previousStatement: 'manager', nextStatement: 'manager',
  },
  {
    type: 'payload', colour: PAYLOAD, tooltip: 'A Payload is one item of equipment that the Payload Manager presents.',
    message0: 'Payload %1 %2', args0: [integer('ID', 1, 1, 65534), text('LABEL', 'Payload')],
    message1: 'category %1', args1: [enumOf('CATEGORY', DEFS.payload.properties.category.enum)],
    message2: 'Functions %1', args2: [{ type: 'input_statement', name: 'FUNCTIONS', check: 'function' }],
    previousStatement: 'payload', nextStatement: 'payload',
  },
  {
    type: 'function', colour: FUNCTION, tooltip: 'A Function is one capability of the Payload. Clients find Functions, receive their reports and operate them. The capability profiles of the Function are in the settings of this block.',
    message0: 'Function %1 %2', args0: [integer('ID', 1, 1, 65534), text('LABEL', 'Function')],
    message1: 'type %1', args1: [enumOf('TYPE', DEFS.function.properties.type.enum)],
    message2: 'activation pattern %1', args2: [enumOf('PATTERN', DEFS.function.properties.activationPattern.enum)],
    ...Object.fromEntries(flagRows.flatMap((r, i) => [[`message${i + 3}`, r.message], [`args${i + 3}`, r.args]])),
    message7: 'Device %1', args7: [{ type: 'input_statement', name: 'DEVICE', check: 'function_device' }],
    previousStatement: 'function', nextStatement: 'function',
  },
  {
    type: 'function_device', colour: DEVICE, tooltip: 'This block sets how the Device behind this Function answers, and what the Device does without a request. Profile actions, properties, measurements and a lost link are in the settings of this block.',
    message0: 'its Device %1', args0: [{ type: 'input_statement', name: 'DO', check: 'device' }],
    previousStatement: 'function_device',
  },
  {
    type: 'client', colour: PARTY, tooltip: 'A Client is a ground station or software on the drone. The dialect support, TIMESYNC and MAVLink FTP of the Client are in the settings of this block.',
    message0: 'Client %1 id %2', args0: [text('NAME', 'Ground station'), text('ID', 'gcs')],
    message1: 'MAVLink system %1 component %2 (each 1 to 255)', args1: [integer('SYSTEM', 255, 1, 255), integer('COMPONENT', 190, 1, 255)],
    previousStatement: 'client', nextStatement: 'client',
  },
  {
    type: 'connector', colour: PARTY, tooltip: 'This block is the Connector between the drone and the payload. The Router, the landed state of the vehicle and operator control are in the settings of this block.',
    message0: 'Connector at %1 bit/s (0 = 57600)', args0: [integer('BPS', 0, 0, 100000000)],
  },
  {
    type: 'device', colour: DEVICE, tooltip: 'This block sets how the Device behind one Function answers, and what the Device does without a request.',
    message0: 'Device behind manager %1 payload %2 function %3', args0: [{ type: 'field_input', name: 'MANAGER', text: 'manager' }, id('PAYLOAD', 1), id('FUNCTION', 1)],
    message1: '%1', args1: [{ type: 'input_statement', name: 'DO', check: 'device' }],
    previousStatement: 'behaviour', nextStatement: 'behaviour',
  },
  {
    type: 'device_operation', colour: DEVICE, tooltip: 'If you do not set an operation, it takes 0.5 s and is successful.',
    message0: 'when a Client requests %1, the Device waits %2 s and %3',
    args0: [dropdown('OPERATION', OPERATIONS), seconds('SECONDS'), dropdown('OUTCOME', [['is successful', 'succeeds'], ['fails', 'fails'], ['faults', 'faults']])],
    previousStatement: 'device', nextStatement: 'device',
  },
  {
    type: 'device_unit_fate', colour: DEVICE, tooltip: 'Use this block for a SINGLE or MULTIPLE Function that you set to fail or fault on ACTIVATE. Without this block, the Device keeps the unit. An ACTIVATE that is successful always uses the unit.',
    message0: 'if ACTIVATE is not successful, its unit is %1', args0: [dropdown('UNIT', [['spent', 'spent'], ['kept', 'reusable'], ['unknown', 'unknown']])],
    previousStatement: 'device', nextStatement: 'device',
  },
  {
    type: 'device_event', colour: DEVICE, tooltip: 'The Function changes state without a request.',
    message0: 'at %1 s, it becomes %2, cause: %3', args0: [seconds('SECONDS'), dropdown('STATE', STATES), dropdown('SOURCE', SOURCES)],
    previousStatement: 'device', nextStatement: 'device',
  },
  {
    type: 'device_health', colour: DEVICE, tooltip: 'The Device reports a change of its health, for example a new fault.',
    message0: 'at %1 s, its health becomes %2', args0: [seconds('SECONDS'), dropdown('HEALTH', ['NOMINAL', 'DEGRADED', 'FAULT', 'UNKNOWN'].map((h) => [h, `PAYLOAD_HEALTH_${h}`]))],
    previousStatement: 'device', nextStatement: 'device',
  },
  {
    type: 'device_profile_event', colour: DEVICE, tooltip: 'The Device starts a profile event. If a bound profile binds the event to the events service, the Payload Manager sends it as EVENT. The simulator keeps the event data as you wrote it in the JSON.',
    message0: 'at %1 s, it starts profile event %2', args0: [seconds('SECONDS'), { type: 'field_input', name: 'EVENT', text: 'event' }],
    previousStatement: 'device', nextStatement: 'device',
  },
  {
    type: 'device_inhibition', colour: DEVICE, tooltip: 'An inhibition source of the Function sets or clears. The catalogue lists these sources. At the start, each source is CLEAR.',
    message0: 'at %1 s, inhibition %2 becomes %3', args0: [seconds('SECONDS'), id('INHIBIT', 1), dropdown('STATE', ['ACTIVE', 'CLEAR', 'UNKNOWN', 'FAULT'].map((v) => [v, `PAYLOAD_INHIBIT_STATE_${v}`]))],
    previousStatement: 'device', nextStatement: 'device',
  },
  {
    type: 'device_units', colour: DEVICE, tooltip: 'This block sets the units of a SINGLE or MULTIPLE Function. One unit is one future activation.',
    message0: 'it has %1 units', args0: [{ type: 'field_number', name: 'CAPACITY', value: 1, min: 1, precision: 1 }],
    message1: '%1', args1: [{ type: 'input_statement', name: 'EVENTS', check: 'unit' }],
    previousStatement: 'device', nextStatement: 'device',
  },
  {
    type: 'device_unit_event', colour: DEVICE, tooltip: 'The units change without a request. A replenishment also clears a fault.',
    message0: 'at %1 s, %2, cause: %3', args0: [seconds('SECONDS'), dropdown('CHANGE', [['a unit is spent', 'unit-spent'], ['it is replenished', 'replenished']]), dropdown('SOURCE', SOURCES)],
    previousStatement: 'unit', nextStatement: 'unit',
  },
  {
    type: 'scenario', colour: SCENARIO, tooltip: 'A Scenario in the Project. To run it, select it in Scenario, in the top bar.',
    message0: 'Scenario %1 runs for %2 s', args0: [{ type: 'field_input', name: 'NAME', text: 'My Scenario' }, { ...seconds('SECONDS'), value: 30, max: DEFS.scenario.properties.untilMs.maximum / 1000 }],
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
    type: 'operator_control', colour: OPERATOR, tooltip: 'The operator requests or releases control of the Payload Manager with MAV_CMD_REQUEST_OPERATOR_CONTROL. A Client does not do this without an operator action.',
    message0: 'at %1 s, %2 %3 control of the Payload Manager', args0: [seconds('SECONDS'), client, dropdown('CONTROL', [['requests', 'request'], ['releases', 'release']])],
    previousStatement: 'operator', nextStatement: 'operator',
  },
  {
    type: 'operator_cancel', colour: OPERATOR, tooltip: 'The operator cancels an earlier request.',
    message0: 'at %1 s, %2 cancels request %3', args0: [seconds('SECONDS'), client, { type: 'field_number', name: 'REQUEST', value: 1, min: 1, precision: 1 }],
    previousStatement: 'operator', nextStatement: 'operator',
  },
  {
    type: 'operator_profile', colour: OPERATOR, tooltip: 'A request that uses the capability profile of the Function. If the request has an input, the input is in the settings of this block.',
    message0: 'at %1 s, %2 %3 %4 of payload %5 function %6',
    args0: [seconds('SECONDS'), client, dropdown('KIND', [['starts action', 'action'], ['reads property', 'read'], ['writes property', 'write']]), id('ID', 1), id('PAYLOAD', 1), id('FUNCTION', 1)],
    previousStatement: 'operator', nextStatement: 'operator',
  },
  {
    type: 'operator_query', colour: OPERATOR, tooltip: 'MAV_CMD_REQUEST_MESSAGE: queries the reports one time. A selector of 0 selects all entries.',
    message0: 'at %1 s, %2 queries %3 one time: payload %4, function %5, record %6', args0: [seconds('SECONDS'), client, message, ...selectors],
    previousStatement: 'operator', nextStatement: 'operator',
  },
  {
    type: 'operator_interval', colour: OPERATOR, tooltip: 'MAV_CMD_SET_MESSAGE_INTERVAL: a positive interval sets a schedule. -1 removes the rule. 0 sets the default again. A selector of 0 selects all entries.',
    message0: 'at %1 s, %2 streams %3 every %4 µs payload %5 function %6 record %7',
    args0: [seconds('SECONDS'), client, message, { type: 'field_number', name: 'INTERVAL', value: 1000000, min: -1, precision: 1 }, ...selectors],
    previousStatement: 'operator', nextStatement: 'operator',
  },
  {
    type: 'fault_message', colour: FAULT, tooltip: 'This fault changes the next messages that agree with the filter. If the name is empty, all messages agree.',
    message0: 'at %1 s, %2 the next %3 %4 sent %5', args0: [seconds('SECONDS'), dropdown('FAULT', [['drop', 'drop'], ['duplicate', 'duplicate']]), count, message, direction],
    previousStatement: 'fault', nextStatement: 'fault',
  },
  {
    type: 'fault_delay', colour: FAULT, tooltip: 'This fault keeps the message and all the messages that its sender sends after it. Thus the message sequence does not change.',
    message0: 'at %1 s, delay the next %2 %3 sent %4 by %5 s', args0: [seconds('SECONDS'), count, message, direction, { ...seconds('HOLD'), value: 1, min: 0.001 }],
    previousStatement: 'fault', nextStatement: 'fault',
  },
  {
    type: 'fault_link', colour: FAULT, tooltip: 'The link stops or starts the transmission of messages.',
    message0: 'at %1 s, the link %2 %3', args0: [seconds('SECONDS'), dropdown('FAULT', [['stops', 'link-down'], ['starts', 'link-up']]), direction],
    previousStatement: 'fault', nextStatement: 'fault',
  },
  {
    type: 'fault_manager', colour: FAULT, tooltip: 'The Payload Manager restarts with a new manager epoch. Or it is demated with its payload and sends nothing, or mated again and switches on with a new manager epoch.',
    message0: 'at %1 s, manager %2 %3', args0: [seconds('SECONDS'), { type: 'field_input', name: 'MANAGER', text: 'manager' }, dropdown('FAULT', [['restarts', 'restart'], ['is demated', 'demate'], ['is mated', 'mate']])],
    previousStatement: 'fault', nextStatement: 'fault',
  },
  {
    type: 'fault_hot_swap', colour: FAULT, tooltip: 'A new payload replaces the payload. The new payload has a new instance epoch.',
    message0: 'at %1 s, manager %2 hot-swaps payload %3', args0: [seconds('SECONDS'), { type: 'field_input', name: 'MANAGER', text: 'manager' }, id('PAYLOAD', 1)],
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

/** The keys each block shows itself, or through the blocks inside it; every other key is kept on the block and edited in its settings. */
const DEVICE_SHOWN = ['manager', 'payloadId', 'functionId', 'operations', 'events', 'resource', 'inhibitions'];
export const SHOWN: Record<string, string[]> = {
  project: ['name', 'payloadManagers', 'clients', 'connector', 'router', 'deviceBehaviours', 'scenarios', 'landedState', 'operatorControl'],
  manager: ['id', 'name', 'systemId', 'componentId', 'clock', 'payloads'],
  payload: ['payloadId', 'label', 'category', 'functions'],
  function: ['functionId', 'label', 'type', 'activationPattern', 'capabilityFlags'],
  function_device: DEVICE_SHOWN,
  device: DEVICE_SHOWN,
  device_operation: ['durationMs', 'outcome', 'unit'],
  device_event: ['atMs', 'activationState', 'changeSource'],
  device_health: ['atMs', 'health'],
  device_inhibition: ['atMs', 'inhibitId', 'inhibitState'],
  device_units: ['capacity', 'events'],
  client: ['id', 'name', 'systemId', 'componentId'],
  scenario: ['name', 'untilMs', 'actions', 'faults', 'deviceBehaviours'],
};
const FAULT_SHOWN = ['atMs', 'fault', 'direction', 'message', 'count', 'delayMs', 'manager', 'payloadId'];
const ACTION_SHOWN = ['atMs', 'client', 'operation', 'profile', 'payloadId', 'functionId', 'resend', 'cancel', 'command', 'control'];
for (const b of BLOCKS) {
  if (b.type.startsWith('fault_')) SHOWN[b.type] = FAULT_SHOWN;
  if (b.type.startsWith('operator_')) SHOWN[b.type] = ACTION_SHOWN;
}
/**
 * The settings of each kind of block: the schema it is edited with (a JSON Pointer into project.schema.json),
 * less the keys in SHOWN. The Connector's settings are three of the Project's own keys.
 */
export const SETTINGS: Record<string, string> = {
  project: '#', manager: '#/$defs/payloadManager', function: '#/$defs/function', function_device: '#/$defs/deviceBehaviour', device: '#/$defs/deviceBehaviour',
  device_operation: '#/$defs/deviceBehaviour/properties/operations/additionalProperties', device_event: '#/$defs/deviceBehaviour/properties/events/items',
  device_health: '#/$defs/deviceBehaviour/properties/events/items', device_inhibition: '#/$defs/deviceBehaviour/properties/inhibitions/items',
  device_units: '#/$defs/deviceBehaviour/properties/resource', client: '#/$defs/client', connector: '#', scenario: '#/$defs/scenario',
  ...Object.fromEntries(BLOCKS.filter((b) => b.type.startsWith('fault_')).map((b) => [b.type, '#/$defs/connectorFault'])),
  ...Object.fromEntries(BLOCKS.filter((b) => b.type.startsWith('operator_')).map((b) => [b.type, '#/$defs/clientAction'])),
};
export const CONNECTOR_SETTINGS = ['router', 'landedState', 'operatorControl'];
/** The schema a block's settings are edited with: its kind's schema, less the keys the block shows. None when it shows them all. */
export function settingsSchema(type: string): Record<string, any> | undefined {
  const pointer = SETTINGS[type];
  if (!pointer) return undefined;
  let sub: any = schema;
  for (const k of pointer.split('/').slice(1)) sub = sub[k];
  if (sub.$ref) sub = DEFS[sub.$ref.split('/').pop()];
  const keys = type === 'connector' ? CONNECTOR_SETTINGS : Object.keys(sub.properties).filter((k) => k !== '$schema' && !SHOWN[type]?.includes(k));
  if (!keys.length) return undefined;
  return { ...sub, $defs: DEFS, description: undefined, anyOf: undefined, oneOf: undefined,
    properties: Object.fromEntries(keys.map((k) => [k, sub.properties[k]])), required: (sub.required ?? []).filter((k: string) => keys.includes(k)) };
}

const deviceSteps = (d: DeviceBehaviour) => inputs({
  DO: chain([
    ...Object.entries(d.operations ?? {}).flatMap(([op, o]) => [
      { type: 'device_operation', ...rest(o, SHOWN.device_operation), fields: { OPERATION: op, SECONDS: o.durationMs / 1000, OUTCOME: o.outcome } },
      ...(o.unit ? [{ type: 'device_unit_fate', fields: { UNIT: o.unit } }] : []),
    ]),
    ...(d.events ?? []).map((e) => (e.activationState
      ? { type: 'device_event', ...rest(e, SHOWN.device_event), fields: { SECONDS: e.atMs / 1000, STATE: e.activationState, SOURCE: e.changeSource } }
      : e.health ? { type: 'device_health', ...rest(e, SHOWN.device_health), fields: { SECONDS: e.atMs / 1000, HEALTH: e.health } }
        : { type: 'device_profile_event', ...rest({ ...e, profileEvent: { ...e.profileEvent, eventId: undefined } }, ['atMs']), fields: { SECONDS: e.atMs / 1000, EVENT: e.profileEvent!.eventId } })),
    ...(d.inhibitions ?? []).map((i) => ({ type: 'device_inhibition', ...rest(i, SHOWN.device_inhibition), fields: { SECONDS: i.atMs / 1000, INHIBIT: i.inhibitId, STATE: i.inhibitState } })),
    ...(d.resource ? [{
      type: 'device_units', fields: { CAPACITY: d.resource.capacity }, ...rest(d.resource, SHOWN.device_units),
      ...inputs({ EVENTS: chain((d.resource.events ?? []).map((e) => ({ type: 'device_unit_event', fields: { SECONDS: e.atMs / 1000, CHANGE: e.change, SOURCE: e.changeSource } }))) }),
    }] : []),
  ]),
});
const deviceBlock = (d: DeviceBehaviour): Block => ({ type: 'device', ...rest(d, DEVICE_SHOWN), fields: { MANAGER: d.manager, PAYLOAD: d.payloadId, FUNCTION: d.functionId }, ...deviceSteps(d) });

/** The Device Behaviour of a device block, or of a function's: `owner` names the function it is nested in. */
function deviceOf(b: Block, owner?: Pick<DeviceBehaviour, 'manager' | 'payloadId' | 'functionId'>): DeviceBehaviour {
  const f = b.fields ?? {};
  const d: DeviceBehaviour = owner ? { ...owner } : { manager: String(f.MANAGER), payloadId: Number(f.PAYLOAD), functionId: Number(f.FUNCTION) };
  const operations: NonNullable<DeviceBehaviour['operations']> = {};
  const events: NonNullable<DeviceBehaviour['events']> = [];
  const inhibitions: NonNullable<DeviceBehaviour['inhibitions']> = [];
  let unit: unknown;
  for (const s of unchain(b.inputs?.DO)) {
    const g = s.fields!;
    if (s.type === 'device_operation') operations[String(g.OPERATION)] = { durationMs: ms(g.SECONDS), outcome: g.OUTCOME as any, ...restOf(s) };
    if (s.type === 'device_unit_fate') unit = g.UNIT;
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
  const activate = operations.PAYLOAD_OPERATION_ACTIVATE;
  if (unit && activate) activate.unit = unit as any; // shortcut: ignored without an ACTIVATE block; warn on the block if visitors trip on it
  const resource = d.resource;
  delete d.resource; // keep the schema's key order
  return { ...d, ...(Object.keys(operations).length ? { operations } : {}), ...(events.length ? { events } : {}), ...(resource ? { resource } : {}), ...(inhibitions.length ? { inhibitions } : {}), ...restOf(b) };
}

const at = (o: { atMs: number }) => ({ SECONDS: o.atMs / 1000 });
const omit = (o: Record<string, unknown>, defaults: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([k, v]) => v !== undefined && v !== defaults[k]));

const actionBlock = (a: ClientAction): Block => {
  const b = actionFields(a);
  // A profile's input and the action's other kept keys share the one data string.
  const data = { ...restOf(b), ...restOf({ type: '', ...rest(a, ACTION_SHOWN) }) };
  return { ...b, ...(Object.keys(data).length ? { data: JSON.stringify(data) } : {}) };
};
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
  // A fields match is kept as it is, and so is a default written out (direction both, a 1 s delay): the log shows the fault's keys.
  const kept = rest(c, FAULT_SHOWN.filter((k) => !(k === 'direction' && f.direction === 'both') && !(k === 'delayMs' && f.delayMs === 1000)));
  if (c.fault === 'drop' || c.fault === 'duplicate') return { type: 'fault_message', ...kept, fields: { ...at(c), FAULT: c.fault, ...match } };
  if (c.fault === 'delay') return { type: 'fault_delay', ...kept, fields: { ...at(c), ...match, HOLD: (f.delayMs ?? 1000) / 1000 } };
  if (c.fault === 'link-down' || c.fault === 'link-up') return { type: 'fault_link', ...kept, fields: { ...at(c), FAULT: c.fault, DIRECTION: match.DIRECTION } };
  if (c.fault === 'restart' || c.fault === 'demate' || c.fault === 'mate') return { type: 'fault_manager', ...kept, fields: { ...at(c), MANAGER: c.manager, FAULT: c.fault } };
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
    if (b.type === 'fault_manager') return { atMs, fault: f.FAULT, manager: String(f.MANAGER) };
    if (b.type === 'fault_hot_swap') return { atMs, fault: 'hot-swap', manager: String(f.MANAGER), payloadId: Number(f.PAYLOAD) };
  })();
  const kept = restOf(b);
  // A default written out stays only while the block still shows that default.
  if (f.DIRECTION !== 'default') delete kept.direction;
  if (ms(f.HOLD) !== 1000) delete kept.delayMs;
  return fault && ({ ...fault, ...kept } as ConnectorFault);
}

const scenarioBlock = (s: Scenario): Block => ({
  type: 'scenario', ...rest(s, SHOWN.scenario),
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

const FLAGGED = (f: FunctionDecl) => Object.fromEntries(FLAGS.map((x) => [flag(x), f.capabilityFlags.includes(x)]));

/** The workspace showing a Project: its Project block holding the Payload Managers, then the Clients, the Connector and the Scenarios. */
export function toBlocks(p: Project): WorkspaceState {
  const behaviours = new Map((p.deviceBehaviours ?? []).map((d) => [`${d.manager}/${d.payloadId}/${d.functionId}`, d]));
  const functionBlock = (m: PayloadManagerDecl, pl: PayloadDecl, f: FunctionDecl): Block => {
    const key = `${m.id}/${pl.payloadId}/${f.functionId}`;
    const d = behaviours.get(key);
    behaviours.delete(key);
    return {
      type: 'function', ...rest(f, SHOWN.function),
      fields: { ID: f.functionId, LABEL: f.label, TYPE: f.type, PATTERN: f.activationPattern, ...FLAGGED(f) },
      ...inputs({ DEVICE: d && { block: { type: 'function_device', ...rest(d, DEVICE_SHOWN), ...deviceSteps(d) } } }),
    };
  };
  const managers = chain(p.payloadManagers.map((m) => ({
    type: 'manager', ...rest(m, SHOWN.manager),
    fields: { NAME: m.name, ID: m.id, SYSTEM: m.systemId, COMPONENT: m.componentId, CLOCK: m.clock ?? 'default' },
    ...inputs({ PAYLOADS: chain(m.payloads.map((pl) => ({
      type: 'payload', fields: { ID: pl.payloadId, LABEL: pl.label, CATEGORY: pl.category },
      ...inputs({ FUNCTIONS: chain(pl.functions.map((f) => functionBlock(m, pl, f))) }),
    }))) }),
  })));
  const top: Block[] = [{ type: 'project', deletable: false, ...rest(p, SHOWN.project), fields: { NAME: p.name }, ...inputs({ MANAGERS: managers }) }];
  const clients = chain(p.clients.map((c) => ({ type: 'client', ...rest(c, SHOWN.client), fields: { NAME: c.name, ID: c.id, SYSTEM: c.systemId, COMPONENT: c.componentId } })));
  if (clients) top.push(clients.block);
  const settings = Object.fromEntries(CONNECTOR_SETTINGS.filter((k) => k in p).map((k) => [k, (p as any)[k]]));
  top.push({ type: 'connector', deletable: false, ...(Object.keys(settings).length ? { data: JSON.stringify(settings) } : {}), fields: { BPS: p.connector.bitsPerSecond ?? 0 } });
  const orphans = chain([...behaviours.values()].map(deviceBlock)); // behaviours for no function in the Project
  if (orphans) top.push(orphans.block);
  top.push(...(p.scenarios ?? []).map(scenarioBlock));
  return { blocks: { languageVersion: 0, blocks: top } };
}

/**
 * The Project the workspace holds. `where`, when given, gets the id of the block behind each
 * object, by its JSON Pointer in the Project, so that a problem at a path can be shown on its block.
 */
export function fromBlocks(state: WorkspaceState, where: Record<string, string> = {}): Project {
  const top = (state.blocks?.blocks ?? []).flatMap((b) => unchain({ block: b }));
  const of = (type: string) => top.filter((b) => b.type === type);
  const mark = (path: string, b: Block) => { if (b.id) where[path] = b.id; };
  const behaviours: DeviceBehaviour[] = [];
  const projectBlock = of('project')[0];
  if (projectBlock) mark('', projectBlock);
  const payloadManagers = unchain(projectBlock?.inputs?.MANAGERS).filter((b) => b.type === 'manager').map((b, i): PayloadManagerDecl => {
    const f = b.fields!;
    mark(`/payloadManagers/${i}`, b);
    const m: PayloadManagerDecl = {
      id: String(f.ID), name: String(f.NAME), systemId: Number(f.SYSTEM), componentId: Number(f.COMPONENT),
      ...(f.CLOCK === 'default' ? {} : { clock: f.CLOCK as PayloadManagerDecl['clock'] }), payloads: [], ...restOf(b),
    };
    m.payloads = unchain(b.inputs?.PAYLOADS).map((pb, j): PayloadDecl => {
      const path = `/payloadManagers/${i}/payloads/${j}`;
      mark(path, pb);
      const payloadId = Number(pb.fields!.ID);
      return {
        payloadId, label: String(pb.fields!.LABEL), category: String(pb.fields!.CATEGORY),
        functions: unchain(pb.inputs?.FUNCTIONS).map((fb, k): FunctionDecl => {
          const g = fb.fields!;
          mark(`${path}/functions/${k}`, fb);
          const functionId = Number(g.ID);
          const device = fb.inputs?.DEVICE?.block;
          if (device) {
            mark(`/deviceBehaviours/${behaviours.length}`, device);
            behaviours.push(deviceOf(device, { manager: m.id, payloadId, functionId }));
          }
          return { functionId, label: String(g.LABEL), type: String(g.TYPE), activationPattern: String(g.PATTERN), capabilityFlags: FLAGS.filter((x) => g[flag(x)] === true), ...restOf(fb) };
        }),
      };
    });
    // A Catalogue Payload Manager keeps the catalogue it had; any other gets one only when a feature needs it (catalogue.ts withCatalogues).
    return m;
  });
  for (const b of of('device')) {
    mark(`/deviceBehaviours/${behaviours.length}`, b);
    behaviours.push(deviceOf(b));
  }
  const clients = of('client').map((b, i): ClientDecl => {
    mark(`/clients/${i}`, b);
    const f = b.fields!;
    return { id: String(f.ID), name: String(f.NAME), systemId: Number(f.SYSTEM), componentId: Number(f.COMPONENT), ...restOf(b) };
  });
  const connectorBlock = of('connector')[0];
  if (connectorBlock) for (const k of ['/connector', ...CONNECTOR_SETTINGS.map((s) => `/${s}`)]) mark(k, connectorBlock);
  const bps = Number(connectorBlock?.fields?.BPS ?? 0);
  const scenarios = of('scenario').map((b, i) => {
    mark(`/scenarios/${i}`, b);
    // Each operator action and Connector Fault has its own path, so that a problem with one shows on its block.
    for (const [input, key, of] of [['OPERATORS', 'actions', actionOf], ['CONNECTOR', 'faults', faultOf]] as const) {
      unchain(b.inputs?.[input]).filter((x) => of(x) !== undefined).forEach((x, j) => mark(`/scenarios/${i}/${key}/${j}`, x));
    }
    return scenarioOf(b);
  });
  return {
    version: 2, ...restOf(projectBlock ?? { type: 'project' }),
    name: String(projectBlock?.fields?.NAME ?? ''),
    payloadManagers, clients,
    connector: { kind: 'direct', ...(bps ? { bitsPerSecond: bps } : {}) },
    ...(behaviours.length ? { deviceBehaviours: behaviours } : {}),
    ...(scenarios.length ? { scenarios } : {}),
    ...(connectorBlock ? restOf(connectorBlock) : {}),
  };
}
