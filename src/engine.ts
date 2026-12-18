// The simulation engine: a pure, deterministic function of a Project and a Scenario, on
// virtual time. Parties exchange real MAVLink 2 frames over a Connector; the UI only
// renders the result.
import { catalogueDocument, catalogueReasons, fileBytes, withCatalogues } from './catalogue.ts';
import { type Fields, display, encode, parse } from './codec.ts';
import { client } from './client.ts';
import { payloadManager } from './manager.ts';
import { type Transfer, transfers } from './ftp.ts';
import type { ClientAction, InventoryChange, Project, Scenario } from './project.ts';
import type { Rule } from './rules.ts';
import { type Requirement, type Tier, refusals, requirements, tiers } from './validation.ts';

export interface Result {
  /** Why the Project cannot be simulated, each with its rule. Empty when it can. */
  refusals: { text: string; rule: Rule }[];
  /** What the configured payload must implement, each with its rule and cost. Empty when refused. */
  requirements: Requirement[];
  /** Each Payload Manager's tier, by its id. */
  tiers: Record<string, Tier>;
  /** Each Catalogue Payload Manager's catalogue as published at startup, and why it needs one; by manager id. */
  catalogues: Record<string, { json: string; bytes: number; reasons: string[] }>;
  /** MAVLink FTP sessions, each shown as one collapsible group; log entries name theirs by index. */
  transfers: Transfer[];
  parties: { id: string; name: string; role: Party['role'] }[];
  log: LogEntry[];
  endMs: number;
}

export interface LogEntry {
  sentMs: number;
  receivedMs: number;
  from: string;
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
  after(ms: number, action: () => void): void;
}

/** Link speed when the Project sets none: a common telemetry-radio and UART rate. The simulator's choice. */
export const DEFAULT_BPS = 57600;
/** Bits on the Connector per frame byte: 8N1 serial framing, as PM's 9600 bit/s ≈ 960 bytes/s. */
export const BITS_PER_BYTE = 10;

export function run(declared: Project, scenario: Scenario): Result {
  const project = withCatalogues(declared); // a feature that needs a catalogue adds one (catalogue.ts)
  const catalogues = Object.fromEntries(project.payloadManagers.filter((m) => m.catalogue).map((m) => {
    const bytes = fileBytes(catalogueDocument(m, m.payloads, 1));
    return [m.id, { json: new TextDecoder().decode(bytes), bytes: bytes.length, reasons: catalogueReasons(m) }];
  }));
  const refused = refusals(project);
  if (refused.length) return { refusals: refused, requirements: [], tiers: tiers(project), catalogues, transfers: [], parties: [], log: [], endMs: 0 };
  const behaviours = [...(scenario.deviceBehaviours ?? []), ...(project.deviceBehaviours ?? [])]; // the Scenario's win
  const parties: Party[] = [...project.payloadManagers.map((m) => payloadManager(m, behaviours)), ...project.clients.map(client)];
  const log: LogEntry[] = [];
  const queue: { t: number; n: number; action: () => void }[] = [];
  let now = 0;
  let n = 0;
  let bitsPerSecond = project.connector.bitsPerSecond ?? DEFAULT_BPS;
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
    get bitsPerSecond() {
      return bitsPerSecond;
    },
    after: (ms, action) => at(now + ms, action),
    send(name, fields, rule) {
      const frame = encode(party.tx, name, fields);
      // A direct Connector: every other party is on the far end.
      const receivers = parties.filter((p) => p !== party);
      const receivedMs = Math.max(now, busyUntil.get(party.id) ?? 0) + (frame.length * BITS_PER_BYTE * 1000) / bitsPerSecond;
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
  for (const c of scenario.inventoryChanges ?? []) at(c.atMs, () => parties.find((p) => p.id === c.manager)?.change?.(c));
  for (const l of scenario.linkSpeeds ?? []) {
    at(l.atMs, () => {
      bitsPerSecond = l.bitsPerSecond;
      for (const p of parties) p.linkChanged?.(io(p));
    });
  }
  while (queue.length && queue[0].t <= scenario.untilMs) {
    const next = queue.shift()!;
    now = next.t;
    next.action();
  }
  const shown = log.filter((e) => e.receivedMs <= scenario.untilMs).sort((a, b) => a.receivedMs - b.receivedMs);
  const speedAt = (ms: number) => (scenario.linkSpeeds ?? []).filter((l) => l.atMs <= ms).sort((a, b) => a.atMs - b.atMs).at(-1)?.bitsPerSecond
    ?? project.connector.bitsPerSecond ?? DEFAULT_BPS;
  return {
    refusals: [],
    requirements: requirements(project),
    tiers: tiers(project),
    catalogues,
    transfers: transfers(shown, speedAt),
    parties: parties.map(({ id, name, role }) => ({ id, name, role })),
    log: shown,
    endMs: scenario.untilMs,
  };
}

