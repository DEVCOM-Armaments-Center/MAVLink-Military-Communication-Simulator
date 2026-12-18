// The simulation engine: a pure, deterministic function of a Project and a Scenario, on
// virtual time. Parties exchange real MAVLink 2 frames over a Connector; the UI only
// renders the result.
import { catalogueDocument, catalogueReasons, fileBytes, withCatalogues } from './catalogue.ts';
import { matches } from './checkpoints.ts';
import { type Fields, componentKey, display, encode, parse } from './codec.ts';
import { client } from './client.ts';
import { systemManager } from './control.ts';
import { type Transfer, transfers } from './ftp.ts';
import { payloadManager } from './manager.ts';
import { type ClientAction, type ConnectorFault, type InventoryChange, type Project, type Scenario, situated } from './project.ts';
import { ROUTER, router } from './router.ts';
import { BITS_PER_BYTE, DEFAULT_BPS } from './numbers.ts';
import { type Rule, RULES } from './rules.ts';
import { type Requirement, type Tier, refusals, requirements, tiers } from './validation.ts';

export interface Result {
  /** Why the Project cannot be simulated, each with its rule. Empty when it can. */
  refusals: { text: string; rule: Rule; at?: string }[];
  /** What the configured payload must implement, each with its rule and cost. Empty when refused. */
  requirements: Requirement[];
  /** Each Payload Manager's tier, by its id. */
  tiers: Record<string, Tier>;
  /** Each Catalogue Payload Manager's catalogue as published at startup, and why it needs one; by manager id. */
  catalogues: Record<string, { json: string; bytes: number; reasons: string[] }>;
  /** MAVLink FTP sessions, each shown as one collapsible group; log entries name theirs by index. */
  transfers: Transfer[];
  /** `address` is the MAVLink system/component; the Router and a Device have none. */
  parties: { id: string; name: string; role: Party['role'] | 'Router' | 'Device'; address?: string }[];
  log: LogEntry[];
  endMs: number;
}

export interface LogEntry {
  sentMs: number;
  receivedMs: number;
  from: string;
  /** Every party the frame reached on this hop, the one it is addressed to first. With a Router, a frame travels to it and then on from it. */
  to: string[];
  name: string;
  /** Decoded as the receiver parsed them, with enum names. */
  fields: Fields;
  frame: number[];
  rule: Rule;
  /** Each Client's belief once this message has been received. */
  beliefs: Record<string, unknown>;
  /** Index of the MAVLink FTP transfer this frame belongs to. */
  transfer?: number;
  /** Why the Connector lost it, or the Router did not forward it, when so. */
  lost?: string;
  /** What made its sender send it: the log index of the message the sender was handling, else the kind of trigger. */
  cause: number | Trigger;
}

/** What makes a party send a message that no received message caused. */
export type Trigger = 'startup' | 'renewal' | 'state change' | 'timeout' | 'operator' | 'fault';

/** One simulated MAVLink component. It sees only frames, and acts only through `io`. */
export interface Party {
  id: string;
  name: string;
  /** A System Manager is on the vehicle, on the Clients' side of the Connector. */
  role: 'Client' | 'Payload Manager' | 'System Manager';
  /** Its MAVLink endpoint (identity and outgoing sequence). */
  tx: any;
  start(io: Io): void;
  receive(message: any, io: Io): void;
  /** Carries out an operator's action from the Scenario (Clients only), for the Payload Manager at `manager` (`system/component`) when it names one. */
  act?(action: ClientAction, io: Io, manager?: string): void;
  /** What it believes at virtual time `nowMs` (Clients only). */
  belief?(nowMs: number): unknown;
  /** Undergoes a restart or a payload hot-swap (Payload Managers only). */
  fault?(fault: ConnectorFault): void;
  /** The Connector's link speed changed (`io.bitsPerSecond`). */
  linkChanged?(io: Io): void;
  /** A payload is attached or a function removed (Payload Managers only). */
  change?(c: InventoryChange): void;
}

export interface Io {
  now: number;
  /** The Connector's current link speed. */
  bitsPerSecond: number;
  send(name: string, fields: Fields, rule: Rule): void;
  /** Runs `action` after `ms`; what it sends has the cause of what set the timer, else `trigger` when given. */
  after(ms: number, action: () => void, trigger?: Trigger): void;
  /** Logs a Device interface exchange between a Payload Manager and its Device; no frame crosses the Connector. */
  device(name: string, fields: Fields, rule: Rule, fromDevice?: boolean): void;
}

/** The log name of each event of the payload side: none of them is a fault of the link. */
const MANAGER_EVENTS: Record<string, string> = {
  restart: 'Payload Manager restarts', 'hot-swap': 'Payload replaced behind the Payload Manager',
  demate: 'Payload and its Payload Manager demated', mate: 'Payload and its Payload Manager mated',
};


/** The vehicle's landed state at a virtual time (MAV_LANDED_STATE entry name), as its autopilot reports it; undefined while none is set. */
export const landedStateAt = (project: Project, scenario: Scenario, nowMs: number) =>
  (scenario.landedStates ?? []).filter((l) => l.atMs <= nowMs).sort((a, b) => a.atMs - b.atMs).at(-1)?.landedState ?? project.landedState;

/** The Router settings of a run: the Scenario's, else the Project's; undefined on a direct Connector. */
export const routerOf = (project: Project, scenario: Scenario) => scenario.router ?? project.router;

const column = ({ id, name, role, tx }: Party) => ({ id, name, role, address: `${tx.srcSystem}/${tx.srcComponent}` });

export function run(declared: Project, scenario: Scenario): Result {
  // The Scenario's Situation is applied first. A feature that needs a catalogue adds one (catalogue.ts); the Scenario's operator control replaces the Project's.
  const base = situated(declared, scenario);
  const project = withCatalogues(scenario.operatorControl ? { ...base, operatorControl: scenario.operatorControl } : base);
  const catalogues = Object.fromEntries(project.payloadManagers.filter((m) => m.catalogue).map((m) => {
    const bytes = fileBytes(catalogueDocument(m, m.payloads, 1));
    return [m.id, { json: new TextDecoder().decode(bytes), bytes: bytes.length, reasons: catalogueReasons(m) }];
  }));
  const refused = refusals(project);
  if (refused.length) return { refusals: refused, requirements: [], tiers: tiers(project), catalogues, transfers: [], parties: [], log: [], endMs: 0 };
  const behaviours = [...(scenario.deviceBehaviours ?? []), ...(project.deviceBehaviours ?? [])]; // the Scenario's win
  const parties: Party[] = [
    ...project.payloadManagers.map((m) => payloadManager(m, behaviours, (scenario.staleProfiles ?? []).filter((x) => x.manager === m.id).map((x) => x.profile))),
    ...project.clients.map((c) => client(c)),
    // The autopilot reports the landed state when the run sets one, and is the system manager under operator control.
    ...(project.operatorControl || landedStateAt(project, scenario, Infinity) ? [systemManager(project.operatorControl, project.payloadManagers[0]?.systemId ?? 1,
      landedStateAt(project, scenario, Infinity) ? { at: (ms) => landedStateAt(project, scenario, ms), changesMs: (scenario.landedStates ?? []).map((l) => l.atMs) } : undefined)] : []),
  ];
  const log: LogEntry[] = [];
  // While the run builds the log, a cause is the entry itself; the log indices are known only once it is sorted.
  type Cause = LogEntry | Trigger;
  let cause: Cause = 'startup';
  const pending = () => cause as LogEntry['cause']; // an entry until the end of the run
  const queue: { t: number; n: number; action: () => void; cause: Cause }[] = [];
  let now = 0;
  let n = 0;
  let bitsPerSecond = project.connector.bitsPerSecond ?? DEFAULT_BPS;
  const at = (t: number, action: () => void, why: Cause = cause) => {
    queue.push({ t, n: n++, action, cause: why });
    queue.sort((a, b) => a.t - b.t || a.n - b.n);
  };
  const busyUntil = new Map<string, number>();
  // Most entries leave a Client's belief as it was: share the last copy then, not one copy per entry.
  // Beliefs are plain JSON (no Map, bigint or undefined), so equal text is an equal belief.
  const lastBelief = new Map<string, { json: string; copy: unknown }>();
  const beliefs = () => Object.fromEntries(parties.filter((p) => p.belief).map((p) => {
    const json = JSON.stringify(p.belief!(now));
    const last = lastBelief.get(p.id);
    if (last?.json !== json) lastBelief.set(p.id, { json, copy: JSON.parse(json) });
    return [p.id, lastBelief.get(p.id)!.copy];
  }));
  const note = (from: string, to: string[], name: string, fields: Fields, rule: Rule) =>
    log.push({ sentMs: now, receivedMs: now, from, to, name, fields, frame: [], rule, beliefs: beliefs(), cause: pending() });

  // Connector Faults: which directions are down, and the drops, delays and duplicates still to apply.
  const down = { uplink: false, downlink: false };
  /** Payload Managers pulled off the Connector with their payload: nothing reaches them until they are mated again. */
  const demated = new Set<string>();
  const armed: { fault: ConnectorFault & { fault: 'drop' | 'delay' | 'duplicate' }; left: number }[] = [];
  const directions = (d = 'both') => (d === 'both' ? ['uplink', 'downlink'] as const : [d as 'uplink' | 'downlink']);
  const apply = (f: ConnectorFault) => {
    const { atMs, fault, ...about } = f;
    // A restart, a replacement, a demate and a mate happen to the payload side, not to the link: they are noted as its events.
    if ('manager' in f) note(f.manager, [], MANAGER_EVENTS[f.fault], about as Fields, f.fault === 'demate' || f.fault === 'mate' ? RULES.demate : RULES.instanceChanges);
    else note('connector', [], `Connector Fault: ${fault}`, about as Fields, RULES.lostReplies);
    if (f.fault === 'drop' || f.fault === 'delay' || f.fault === 'duplicate') armed.push({ fault: f, left: f.count ?? 1 });
    else if (f.fault === 'link-down' || f.fault === 'link-up') for (const d of directions(f.direction)) down[d] = f.fault === 'link-down';
    else if ('manager' in f) {
      if (f.fault === 'demate') demated.add(f.manager);
      if (f.fault === 'mate') demated.delete(f.manager);
      parties.find((p) => p.id === f.manager)?.fault?.(f);
    }
  };

  const drone = routerOf(project, scenario) && router(routerOf(project, scenario)!);
  /**
   * One hop of a frame: from its sender, or from the Router, to `receivers` (to the Router when there are none).
   * `direction` is the way it crosses the Connector, where the Connector Faults act; a hop on a Client's link has none.
   */
  const carry = (from: string, frame: number[], name: string, rule: Rule, receivers: Party[], direction?: 'uplink' | 'downlink', arrived?: () => void) => {
    const onConnector = receivers.filter((p) => !demated.has(p.id));
    const unmated = onConnector.length < receivers.length && !onConnector.some((p) => p.role === 'Payload Manager') ? 'payload demated' : undefined;
    const target = parse(frame);
    const addressed = (p: Party) => +(p.tx.srcSystem === target.target_system && p.tx.srcComponent === target.target_component);
    const to = receivers.length ? [...receivers].sort((a, b) => addressed(b) - addressed(a)).map((p) => p.id) : [ROUTER];
    const sent = display(target);
    const hit = direction && armed.find(({ fault: f, left }) => left > 0 && directions(f.direction).includes(direction)
      && (!f.message || f.message === name) && matches(sent, f.fields ?? {}));
    if (hit) hit.left--;
    const delay = hit?.fault.fault === 'delay' ? hit.fault.delayMs ?? 1000 : 0;
    const copies = hit?.fault.fault === 'duplicate' ? 2 : 1;
    const lost = direction && down[direction] ? `${direction} down` : hit?.fault.fault === 'drop' ? 'dropped' : unmated;
    const line = `${from}>${direction}`; // frames queue behind one another on each link, in each direction
    for (let copy = 0; copy < copies; copy++) {
      const receivedMs = Math.max(now, busyUntil.get(line) ?? 0) + (frame.length * BITS_PER_BYTE * 1000) / bitsPerSecond + (copy ? 0 : delay);
      busyUntil.set(line, receivedMs);
      const entry: LogEntry = { sentMs: now, receivedMs, from, to, name, fields: {}, frame, rule, beliefs: {}, cause: pending() };
      log.push(entry);
      if (lost) {
        Object.assign(entry, { fields: sent, beliefs: beliefs(), lost });
        continue;
      }
      at(receivedMs, () => {
        const message = parse(frame);
        entry.fields = display(message);
        cause = entry;
        for (const r of onConnector) r.receive(message, io(r));
        entry.beliefs = beliefs();
        arrived?.();
      });
    }
  };

  const io = (party: Party): Io => ({
    get now() {
      return now;
    },
    get bitsPerSecond() {
      return bitsPerSecond;
    },
    after: (ms, action, trigger) => at(now + ms, action, trigger),
    device(name, fields, rule, fromDevice = false) {
      const device = `${party.id}-device`;
      note(fromDevice ? device : party.id, [fromDevice ? party.id : device], name, fields, rule);
    },
    send(name, fields, rule) {
      const frame = encode(party.tx, name, fields);
      const others = parties.filter((p) => p !== party);
      // A direct Connector is one shared link: every other party receives the frame, whoever it is addressed to.
      const managerSide = party.role === 'Payload Manager';
      if (!drone) return carry(party.id, frame, name, rule, others, managerSide ? 'downlink' : 'uplink');
      // With a Router each party has its own link to it; a Payload Manager's is the Connector.
      carry(party.id, frame, name, rule, [], managerSide ? 'downlink' : undefined, () => {
        const { to, rule: why, lost } = drone.forward(frame, party.id, parties.map((p) => p.id));
        if (lost) return log.push({ sentMs: now, receivedMs: now, from: ROUTER, to: [], name, fields: display(parse(frame)), frame, rule: why, beliefs: beliefs(), lost, cause: pending() });
        const onward = others.filter((p) => to.includes(p.id));
        // shortcut: one transmission to the Payload Managers and one to the Clients, so the links on a side share a queue; queue each link by itself if their load ever differs enough to show.
        const managers = onward.filter((p) => p.role === 'Payload Manager');
        if (managers.length) carry(ROUTER, frame, name, why, managers, 'uplink');
        if (managers.length < onward.length) carry(ROUTER, frame, name, why, onward.filter((p) => p.role !== 'Payload Manager'));
      });
    },
  });

  for (const f of scenario.faults ?? []) at(f.atMs, () => apply(f), 'fault');
  for (const p of parties) p.start(io(p));
  for (const a of scenario.actions ?? []) {
    const party = parties.find((p) => p.id === a.client);
    const manager = project.payloadManagers.find((m) => m.id === a.manager);
    // A manager the Project does not have is no manager the Client knows: the action does nothing.
    at(a.atMs, () => party?.act?.(a, io(party), a.manager === undefined ? undefined : manager ? componentKey(manager.systemId, manager.componentId) : ''), 'operator');
  }
  for (const c of scenario.inventoryChanges ?? []) at(c.atMs, () => parties.find((p) => p.id === c.manager)?.change?.(c), 'state change');
  for (const l of scenario.linkSpeeds ?? []) {
    at(l.atMs, () => {
      bitsPerSecond = l.bitsPerSecond;
      for (const p of parties) p.linkChanged?.(io(p));
    }, 'state change');
  }
  while (queue.length && queue[0].t <= scenario.untilMs) {
    const next = queue.shift()!;
    now = next.t;
    cause = next.cause;
    next.action();
  }
  const shown = log.filter((e) => e.receivedMs <= scenario.untilMs).sort((a, b) => a.receivedMs - b.receivedMs);
  const index = new Map(shown.map((e, i) => [e, i]));
  for (const e of shown) if (typeof e.cause === 'object') e.cause = index.get(e.cause)!;
  const speedAt = (ms: number) => (scenario.linkSpeeds ?? []).filter((l) => l.atMs <= ms).sort((a, b) => a.atMs - b.atMs).at(-1)?.bitsPerSecond
    ?? project.connector.bitsPerSecond ?? DEFAULT_BPS;
  return {
    refusals: [],
    requirements: requirements(project),
    tiers: tiers(project),
    catalogues,
    transfers: transfers(shown, speedAt),
    // One column per party: each Client, the Router, the system manager, then each Payload Manager beside its Device.
    parties: [
      ...parties.filter((p) => p.role === 'Client').map(column),
      ...(drone ? [{ id: ROUTER, name: 'Router', role: 'Router' as const }] : []),
      ...parties.filter((p) => p.role === 'System Manager').map(column),
      ...parties.filter((p) => p.role === 'Payload Manager').flatMap((p) => [column(p), { id: `${p.id}-device`, name: 'Device', role: 'Device' as const }]),
    ],
    log: shown,
    endMs: scenario.untilMs,
  };
}
