// The Project and Scenario documents (project.schema.json, version 2), and the presets file. The Project JSON
// is the only contract between the editors and the engine.

export interface Project {
  version: 2;
  name: string;
  description?: string;
  payloadManagers: PayloadManagerDecl[];
  clients: ClientDecl[];
  /** bitsPerSecond: the link speed used for every transfer time (engine.ts DEFAULT_BPS when absent). */
  connector: { kind: 'direct'; bitsPerSecond?: number };
  /** Present: the drone stands between the Clients and the Payload Managers as a Router, each party on its own link to it. */
  router?: RouterDecl;
  deviceBehaviours?: DeviceBehaviour[];
  /** The visitor's own Scenarios, run against this Project; scripted with blocks or the form. */
  scenarios?: Scenario[];
  /**
   * The vehicle's landed state when the run starts (MAV_LANDED_STATE entry name); not reported when absent.
   * The autopilot party reports it in EXTENDED_SYS_STATE, and each Client reads it from there.
   */
  landedState?: string;
  /** Present: the vehicle uses the operator control protocol of development.xml, and its system manager publishes CONTROL_STATUS. */
  operatorControl?: OperatorControlDecl;
}

/** The vehicle's system manager and the control it publishes in CONTROL_STATUS when the run starts. */
export interface OperatorControlDecl {
  /** The component that sends CONTROL_STATUS with GCS_CONTROL_STATUS_FLAGS_SYSTEM_MANAGER, such as the autopilot. */
  systemManager: { id: string; name: string; systemId: number; componentId: number };
  /** System ID of the GCS in control; 0: none. */
  gcsMain: number;
  /** Multi-owner mode: further GCS system IDs that may send state-changing requests, but no special controlled operation. */
  gcsSecondary?: number[];
  /** Whether a request for control is granted without asking the GCS in control. Default true. */
  takeoverAllowed?: boolean;
}

/** Router settings. A preset (presets.json) is one of these for a named firmware. */
export interface RouterDecl {
  /**
   * route-by-target: built with the dialect, it reads every target. The other two know only the upstream
   * definitions, and broadcast or drop a frame whose message ID they cannot decode.
   */
  behaviour: 'route-by-target' | 'broadcast-undecodable' | 'drop-undecodable';
  /** The id of the preset these settings were taken from. */
  preset?: string;
}

/** presets.json: Router settings for named firmware, each stating how its behaviour is known. */
export interface Presets {
  routers: { id: string; name: string; router: RouterDecl; provenance: string; source?: FirmwareSource }[];
}

/** Where a firmware reading comes from, pinned so that a TDP can cite it. */
export interface FirmwareSource {
  firmware: string;
  /** GitHub owner/repository of `commit`. */
  repository: string;
  commit: string;
  parameter: string;
  references: { what: string; url: string }[];
  signedLinks: string;
  controlStatus: string;
}

/** How the Device behind one function answers each operation, and what it does by itself. */
export interface DeviceBehaviour {
  manager: string;
  payloadId: number;
  functionId: number;
  /** Keyed by PAYLOAD_OPERATION entry name. An operation not listed takes 500 ms and succeeds. */
  operations?: Record<string, DeviceAnswer & { unit?: UnitFate }>;
  /** How the Device carries out each profile action; one not listed takes 500 ms, succeeds, and returns no result. */
  actions?: (DeviceAnswer & { actionId: number; result?: unknown })[];
  /** The Device's value of each profile property, as a read returns it until a write changes it. */
  properties?: { propertyId: number; value: unknown; durationMs?: number }[];
  events?: DeviceEvent[];
  /** The units behind a SINGLE or MULTIPLE function. A SINGLE function always has one; a MULTIPLE function with none declared has one. */
  resource?: { capacity: number; events?: ResourceEvent[] };
  /** The Device's inhibition sources change. Every listed inhibition starts CLEAR. */
  inhibitions?: InhibitionEvent[];
  /** The Device's readings. Every listed measurement starts NOT_AVAILABLE. */
  measurements?: MeasurementEvent[];
  /** The Payload Manager loses its link to this function's Device: it has nothing new to report of it. */
  linkLostAtMs?: number;
}

export interface InhibitionEvent {
  atMs: number;
  inhibitId: number;
  inhibitState: string; // PAYLOAD_INHIBIT_STATE entry name
  inhibitReason?: string; // PAYLOAD_INHIBIT_REASON entry name
  measurementId?: number;
  measurementRole?: string; // PAYLOAD_INHIBIT_MEASUREMENT_ROLE entry name
}

export interface MeasurementEvent {
  atMs: number;
  measurementId: number;
  value?: number;
  measurementValidity?: string; // PAYLOAD_MEASUREMENT_VALIDITY entry name, VALID when absent
  health?: string; // PAYLOAD_HEALTH entry name, NOMINAL when absent
}
export type DeviceOutcome = 'succeeds' | 'fails' | 'faults';
export interface DeviceAnswer {
  durationMs: number;
  outcome: DeviceOutcome;
  /** Progress reported with EXECUTING. */
  progressPct?: number;
  /** How the Device answers each cancel, in order; the last answers every later one. Absent: it stops at once. */
  cancel?: CancelAnswer[];
}
export interface CancelAnswer { decision: 'stops' | 'refuses'; decideMs: number; stopMs?: number }
/** What became of the unit when an ACTIVATE of a SINGLE or MULTIPLE function does not succeed. Not given: reusable. */
export type UnitFate = 'spent' | 'reusable' | 'unknown';

/** The function changes state, or its health changes, or it triggers a profile event, without a request, at a virtual time. */
export interface DeviceEvent {
  atMs: number;
  activationState?: string; // PAYLOAD_ACTIVATION_STATE entry name
  changeSource?: 'PAYLOAD_CHANGE_SOURCE_FUNCTION' | 'PAYLOAD_CHANGE_SOURCE_BOUND_SERVICE' | 'PAYLOAD_CHANGE_SOURCE_EXTERNAL_INPUT' | 'PAYLOAD_CHANGE_SOURCE_POLICY';
  health?: string; // PAYLOAD_HEALTH entry name
  /** A profile event the Device triggers, after any change above; its data by dataSchema property name. */
  profileEvent?: { eventId: string; data?: Record<string, number> };
}

/** The Device's units change without a request, at a virtual time. */
export interface ResourceEvent {
  atMs: number;
  change: 'unit-spent' | 'replenished';
  changeSource: NonNullable<DeviceEvent['changeSource']>;
}

/** A Payload Manager described by its runtime declarations; with a catalogue, a Catalogue Payload Manager. */
export interface PayloadManagerDecl {
  id: string;
  name: string;
  systemId: number;
  componentId: number;
  /** Trusted UTC, or a monotonic clock only (the default), which Clients estimate with TIMESYNC. */
  clock?: 'trusted-utc' | 'monotonic';
  payloads: PayloadDecl[];
  /** A document valid against the dialect's catalogue schema (release/payloads.schema.json), as at the manager's first startup. */
  catalogue?: Record<string, any>;
  /** false: it does not support control of its own component, and applies only the system manager's control. Default true. */
  ownControl?: boolean;
  /** Its local authorisation policy: requester system IDs accepted besides its own system; absent, every requester is authorised. */
  authorisedSystems?: number[];
  /** Whether each payload and function stays on the same equipment across the manager's restarts (GP #stops). */
  sameEquipmentAcrossRestarts?: boolean;
}

export interface PayloadDecl {
  payloadId: number;
  label: string;
  category: string; // PAYLOAD_CATEGORY entry name
  functions: FunctionDecl[];
}

export interface FunctionDecl {
  functionId: number;
  label: string;
  type: string; // PAYLOAD_FUNCTION_TYPE entry name
  activationPattern: string; // PAYLOAD_ACTIVATION_PATTERN entry name
  capabilityFlags: string[]; // PAYLOAD_CAPABILITY_FLAGS entry names
  /** Capability profile documents bound to the function (the dialect's capabilityProfileDocument). */
  profiles?: Record<string, any>[];
}

export interface ClientDecl {
  id: string;
  name: string;
  systemId: number;
  componentId: number;
  /**
   * `none`: the Client does not support the Payload Manager's definition manifest. It still reads the
   * frozen fields with its own definitions and may send generic stops (PM #versions). Default `full`.
   */
  dialectSupport?: 'full' | 'none';
  /** false: it runs no TIMESYNC exchanges, so it has no usable time basis for a monotonic-only Payload Manager. */
  timesync?: boolean;
  /** false: it cannot read files over MAVLink FTP, so it gets no catalogue, capability profile or events metadata. */
  mavlinkFtp?: boolean;
}

export interface Scenario {
  name: string;
  description?: string;
  /** Link to the specification sequence this Scenario reproduces. */
  rule?: string;
  /** Virtual time at which the run ends, in milliseconds. */
  untilMs: number;
  /** What each Client's operator does, at virtual times. */
  actions?: ClientAction[];
  /** A Situation: changes to the Project for this run only (situated, below). The schema has it on built-in Scenarios. */
  situation?: Situation;
  /** The Router for this Scenario, in place of the Project's. */
  router?: RouterDecl;
  /** The operator control for this Scenario, in place of the Project's. */
  operatorControl?: OperatorControlDecl;
  /** Device Behaviours for this Scenario; one for a function replaces the Project's for it. */
  deviceBehaviours?: DeviceBehaviour[];
  /** The Connector's link speed changes at virtual times. */
  linkSpeeds?: { atMs: number; bitsPerSecond: number }[];
  /** Payloads attached to, or functions removed from, a Payload Manager at virtual times. */
  inventoryChanges?: InventoryChange[];
  /** The vehicle's landed state changes, at virtual times. */
  landedStates?: { atMs: number; landedState: string }[];
  checkpoints?: Checkpoint[];
  /** Connector Faults, applied at virtual times. */
  faults?: ConnectorFault[];
  /** Capability profiles a Payload Manager serves with bytes that do not match the catalogue's digest (a stale file on its server), by profileId/profileVersion. */
  staleProfiles?: { manager: string; profile: string }[];
}

/**
 * An entry with the id of a party the Project has changes it: its keys replace the party's, and its payloads
 * (by payloadId) and their functions (by functionId) change in the same way. An entry with a new id is added whole.
 */
export interface Situation {
  clients?: (Partial<ClientDecl> & { id: string })[];
  payloadManagers?: (Partial<Omit<PayloadManagerDecl, 'payloads'>> & {
    id: string;
    payloads?: (Partial<Omit<PayloadDecl, 'functions'>> & { payloadId: number; functions?: (Partial<FunctionDecl> & { functionId: number })[] })[];
  })[];
}

/** The key that identifies an entry of each list a Situation changes. */
const SITUATION_KEYS: Record<string, string> = { clients: 'id', payloadManagers: 'id', payloads: 'payloadId', functions: 'functionId' };
const merge = (base: any, change: any): any => ({ ...base, ...Object.fromEntries(Object.entries(change).map(([k, v]: [string, any]) => {
  const key = SITUATION_KEYS[k];
  if (!key) return [k, v];
  const had: any[] = base[k] ?? [];
  // An entry the list has is changed in its place; a new one goes last.
  return [k, [...had.map((b) => merge(b, v.find((c: any) => c[key] === b[key]) ?? {})), ...v.filter((c: any) => !had.some((b) => b[key] === c[key]))]];
})) });
/** The Project a Scenario runs on: the Project with the Scenario's Situation applied. Applying it again changes nothing. */
export const situated = (project: Project, scenario: Scenario): Project => (scenario.situation ? merge(project, scenario.situation) : project);

/**
 * The Project that "Try it in Build" opens: the Example with the Scenario's Situation applied, and the Scenario
 * as the Project's own, so that its run stays while the visitor changes the blocks. A copy: Build changes it in place.
 */
export function forBuild(example: Project, scenario: Scenario & { example?: string; key?: string }): Project {
  const { situation, example: _example, key: _key, ...own } = scenario;
  const project = situated(example, scenario);
  return structuredClone({ ...project, scenarios: [own, ...(project.scenarios ?? [])] });
}

/** A payload attached to a Payload Manager, a function (all of a payload's when functionId is absent) removed, or a function redescribed. */
export type InventoryChange = { atMs: number; manager: string } & (
  | { attach: PayloadDecl }
  | { remove: { payloadId: number; functionId?: number } }
  /** The function moves to a new descriptor (a new descriptor_revision), with a new label when one is given. */
  | { redescribe: { payloadId: number; functionId: number; label?: string } }
);
/**
 * A Connector Fault, or an event of the payload side: a Payload Manager restart, a payload replaced behind it (hot-swap),
 * or the payload pulled off the Connector with its Payload Manager (demate) and put back (mate).
 * Uplink is Client to Payload Manager, downlink the reverse. drop, delay and
 * duplicate act on the next `count` matching messages sent from `atMs`; delay holds the message
 * and everything its sender sends after it, so nothing is reordered (reordering is out of scope).
 */
export type ConnectorFault = { atMs: number } & (
  | { fault: 'drop' | 'delay' | 'duplicate'; direction?: Direction; message?: string; fields?: Record<string, unknown>; count?: number; delayMs?: number }
  | { fault: 'link-down' | 'link-up'; direction?: Direction }
  | { fault: 'restart' | 'demate' | 'mate'; manager: string }
  | { fault: 'hot-swap'; manager: string; payloadId: number }
);
export type Direction = 'uplink' | 'downlink' | 'both';

/**
 * An operator requests a generic operation, or resends an earlier request unchanged.
 * `manager`: the id of the Payload Manager it is for; left out, the first one the Client discovered.
 */
export type ClientAction = { atMs: number; client: string; manager?: string } & (
  | { operation: string; payloadId: number; functionId: number } // PAYLOAD_OPERATION entry name
  | { profile: ProfileRequest; payloadId: number; functionId: number }
  | { resend: number } // request_id
  | { cancel: number } // request_id
  | { command: ReportCommand }
  | { control: 'request' | 'release'; allowTakeover?: boolean } // MAV_CMD_REQUEST_OPERATOR_CONTROL, to the Payload Manager
);

/** An action invoked, or a property read or written, by ID; input is any JSON value. */
export type ProfileRequest = ({ action: number } | { read: number } | { write: number }) & { input?: unknown };

/** MAV_CMD_REQUEST_MESSAGE or MAV_CMD_SET_MESSAGE_INTERVAL for a report; a selector left out is 0, the wildcard. */
export interface ReportCommand {
  name: 'MAV_CMD_REQUEST_MESSAGE' | 'MAV_CMD_SET_MESSAGE_INTERVAL';
  message: string; // message name, such as PAYLOAD_STATE
  /** MAV_CMD_SET_MESSAGE_INTERVAL only, in microseconds: positive schedules, -1 removes the rule, 0 restores the default. */
  intervalUs?: number;
  payloadId?: number;
  functionId?: number;
  recordId?: number;
}

/**
 * Checked in order: each one must be met at or after the log entry that met the one before.
 * `message` matches a logged message by name, parties and decoded field values;
 * `belief` matches part of a Client's belief after a log entry. A message checkpoint matches only
 * delivered messages unless `lost`; with `absent` it is met when no later entry matches.
 */
export type Checkpoint = { label: string } & (
  | { message: { name: string; from?: string; to?: string; fields?: Record<string, unknown>; count?: number; withinMs?: number; lost?: boolean; absent?: boolean } }
  | { belief: { client: string; expect: Record<string, unknown> } }
);
