// The simulation engine: a pure, deterministic function of a Project and a Scenario, on
// virtual time. Parties exchange real MAVLink 2 frames over a Connector; the UI only
// renders the result.
import { type Fields, display, encode, parse } from './codec.ts';
import { client } from './client.ts';
import { payloadManager } from './manager.ts';
import type { ClientAction, Project, Scenario } from './project.ts';
import { type Rule, RULES } from './rules.ts';

export interface Result {
  /** Why the Project cannot be simulated, each with its rule. Empty when it can. */
  refusals: { text: string; rule: Rule }[];
  /** What the configured payload must implement, each with its rule and cost. */
  requirements: { text: string; rule: Rule }[];
  parties: { id: string; name: string; role: Party['role'] }[];
  log: LogEntry[];
  endMs: number;
}

export interface LogEntry {
  sentMs: number;
  receivedMs: number;
  from: string;
  /** Every party the frame reached, the one it is addressed to first. */
  to: string[];
  name: string;
  /** Decoded as the receiver parsed them, with enum names. */
  fields: Fields;
  frame: number[];
  rule: Rule;
  /** Each Client's belief once this message has been received. */
  beliefs: Record<string, unknown>;
}

/** One simulated MAVLink component. It sees only frames, and acts only through `io`. */
export interface Party {
  id: string;
  name: string;
  role: 'Client' | 'Payload Manager';
  /** Its MAVLink endpoint (identity and outgoing sequence). */
  tx: any;
  start(io: Io): void;
  receive(message: any, io: Io): void;
  /** Carries out an operator's action from the Scenario (Clients only). */
  act?(action: ClientAction, io: Io): void;
  /** What it believes at virtual time `nowMs` (Clients only). */
  belief?(nowMs: number): unknown;
}

export interface Io {
  now: number;
  send(name: string, fields: Fields, rule: Rule): void;
  after(ms: number, action: () => void): void;
}

// shortcut: every frame takes a fixed 5 ms on the Connector; ticket 07 brings link speed.
const FRAME_MS = 5;

export function run(project: Project, scenario: Scenario): Result {
  const behaviours = [...(scenario.deviceBehaviours ?? []), ...(project.deviceBehaviours ?? [])]; // the Scenario's win
  const parties: Party[] = [...project.payloadManagers.map((m) => payloadManager(m, behaviours)), ...project.clients.map(client)];
  const refusals = duplicateClientIdentities(project);
  if (refusals.length) return { refusals, requirements: [], parties: parties.map(({ id, name, role }) => ({ id, name, role })), log: [], endMs: scenario.untilMs };
  const log: LogEntry[] = [];
  const queue: { t: number; n: number; action: () => void }[] = [];
  let now = 0;
  let n = 0;
  const at = (t: number, action: () => void) => {
    queue.push({ t, n: n++, action });
    queue.sort((a, b) => a.t - b.t || a.n - b.n);
  };
  const busyUntil = new Map<string, number>();
  const beliefs = () =>
    Object.fromEntries(parties.filter((p) => p.belief).map((p) => [p.id, structuredClone(p.belief!(now))]));

  const io = (party: Party): Io => ({
    get now() {
      return now;
    },
    after: (ms, action) => at(now + ms, action),
    send(name, fields, rule) {
      const frame = encode(party.tx, name, fields);
      // A direct Connector is one shared link: every other party receives the frame, whoever it is addressed to.
      const addressed = (p: Party) => +(p.tx.srcSystem === fields.target_system && p.tx.srcComponent === fields.target_component);
      const receivers = parties.filter((p) => p !== party).sort((a, b) => addressed(b) - addressed(a));
      const receivedMs = Math.max(now, busyUntil.get(party.id) ?? 0) + FRAME_MS;
      busyUntil.set(party.id, receivedMs);
      const entry: LogEntry = { sentMs: now, receivedMs, from: party.id, to: receivers.map((p) => p.id), name, fields: {}, frame, rule, beliefs: {} };
      log.push(entry);
      at(receivedMs, () => {
        const message = parse(frame);
        entry.fields = display(message);
        for (const r of receivers) r.receive(message, io(r));
        entry.beliefs = beliefs();
      });
    },
  });

  for (const p of parties) p.start(io(p));
  for (const a of scenario.actions ?? []) {
    const party = parties.find((p) => p.id === a.client);
    at(a.atMs, () => party?.act?.(a, io(party)));
  }
  while (queue.length && queue[0].t <= scenario.untilMs) {
    const next = queue.shift()!;
    now = next.t;
    next.action();
  }
  return {
    refusals: [],
    requirements: [],
    parties: parties.map(({ id, name, role }) => ({ id, name, role })),
    log: log.filter((e) => e.receivedMs <= scenario.untilMs).sort((a, b) => a.receivedMs - b.receivedMs),
    endMs: scenario.untilMs,
  };
}

/** Clients that share a system and component ID: a Payload Manager and they themselves could not tell their requests apart. */
function duplicateClientIdentities(project: Project): Result['refusals'] {
  return project.clients.flatMap((c, i) => project.clients.slice(0, i)
    .filter((earlier) => earlier.systemId === c.systemId && earlier.componentId === c.componentId)
    .map((earlier) => ({ text: `${earlier.name} and ${c.name} both use MAVLink identity ${c.systemId}/${c.componentId}. Give each Client its own system or component ID.`, rule: RULES.clientIdentity })));
}
