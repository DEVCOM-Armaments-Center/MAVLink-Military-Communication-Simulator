// Queries and stream rules at the Payload Manager: MAV_CMD_REQUEST_MESSAGE and
// MAV_CMD_SET_MESSAGE_INTERVAL with their COMMAND_ACK results, the output path's periodic
// budget and reply window, and whole rules suspended when the link's capacity falls.
// Renewals are not here: they come from the reserve (manager.ts), so no rule change stops them.
// GP #querying-and-streaming-reports, #command-results.
import { BITS_PER_BYTE } from './engine.ts';
import { INHIBIT_RULES } from './inhibitions.ts';
import { mavlink20 } from './mavlink.ts';
import { GP, type Rule, RULES } from './rules.ts';

const BUDGET_READING =
  'Simulator interpretation: the specification lets each output path set its budget, reserve and reply window. ' +
  'In the simulator, the periodic budget is half of the Connector capacity (link speed at 10 bits for each byte), and the reserve is the other half. ' +
  'The reply window is 2 s, and the maximum inventory is the declared functions. The simulator counts frames at their full length with no signature. ' +
  'The Payload Manager sends not more than one STATUSTEXT each second. The next STATUSTEXT counts the changes that occur before then.';
export const STREAM_RULES = {
  ruleChanged: { text: 'The message ID and the complete selector tuple identify a rule. The rule belongs to the output path. A command for the same tuple replaces the rule. -1 removes only the identical rule, also when its target is not there.', href: `${GP}#command-results` },
  scheduled: { text: 'A positive interval schedules each matching record. Where rules overlap, the shortest interval applies, with one schedule for each record. Each scheduled report is a new observation.', href: `${GP}#querying-and-streaming-reports` },
  overBudget: { text: 'The Payload Manager answers TEMPORARILY_REJECTED and changes nothing in these conditions: the worst-case load of a schedule is more than the budget, or the replies to a query do not fit in the spare budget within the reply window.', href: `${GP}#command-results`, reading: BUDGET_READING },
  denied: { text: 'The Payload Manager answers DENIED to a selector or interval that is non-finite, fractional, reserved or out of range. It also answers DENIED to an unused parameter that is not zero.', href: `${GP}#command-results` },
  failed: { text: 'The Payload Manager answers FAILED to a query, or to a rate other than -1, that names a payload or function that does not exist.', href: `${GP}#command-results` },
  suspended: { text: 'When the capacity decreases, the Payload Manager keeps its reserve and suspends full rules. It suspends the broadest wildcard rules first. If two rules are equal, it suspends the newer rule first. It resumes a rule only when its full reservation fits. It sends a STATUSTEXT for each change.', href: `${GP}#querying-and-streaming-reports`, reading: BUDGET_READING },
} satisfies Record<string, Rule>;

export const BUDGET_SHARE = 0.5;
export const REPLY_WINDOW_MS = 2000;
const MAX_SELECTOR = 65534;
const MAX_CORRELATION = 16777215;
/** MAVLink 2 header and checksum; the simulator's links are unsigned. */
const FRAME_OVERHEAD = 12;
/** The least time between two STATUSTEXT reports of rule changes: the simulator's rate limit. */
export const STATUSTEXT_MS = 1000;

/** Reports a Payload Manager can query and stream, and what one record of each is. PAYLOAD_INHIBIT and PAYLOAD_MEASUREMENT need a catalogue. */
export type Report = 'PAYLOAD_INFO' | 'PAYLOAD_STATE' | 'PAYLOAD_RESOURCE' | 'PAYLOAD_INHIBIT' | 'PAYLOAD_MEASUREMENT' | 'PAYLOAD_CATALOGUE_STATUS';
const REPORTS: Report[] = ['PAYLOAD_INFO', 'PAYLOAD_STATE', 'PAYLOAD_RESOURCE', 'PAYLOAD_INHIBIT', 'PAYLOAD_MEASUREMENT', 'PAYLOAD_CATALOGUE_STATUS'];
/** The reports with a record selector besides payload_id and function_id. */
const RECORDED: Report[] = ['PAYLOAD_RESOURCE', 'PAYLOAD_INHIBIT', 'PAYLOAD_MEASUREMENT'];
const REPLY_RULES: Partial<Record<Report, Rule>> = {
  PAYLOAD_INFO: RULES.payloadInfo, PAYLOAD_RESOURCE: RULES.resourceQuery, PAYLOAD_INHIBIT: INHIBIT_RULES.inhibitQuery, PAYLOAD_MEASUREMENT: INHIBIT_RULES.measurementQuery,
};

/**
 * One current function. `resourceId`: set for a function that reports a resource; PAYLOAD_RESOURCE has one record for each.
 * `inhibitIds` and `measurementIds`: its catalogue inventory.
 */
export interface Target { payloadId: number; functionId: number; resourceId?: number; inhibitIds?: number[]; measurementIds?: number[] }
/** One record of a report: a function, and for a recorded report its record selector. */
export interface Rec { payloadId: number; functionId: number; recordId?: number }

export interface StreamHost {
  now(): number;
  bitsPerSecond(): number;
  /** The current functions, which are also the maximum inventory: an attached payload raises it at once (GP #querying-and-streaming-reports). */
  functions(): Target[];
  /** Whether the manager publishes a catalogue, which PAYLOAD_INHIBIT and PAYLOAD_MEASUREMENT need. */
  catalogue?: boolean;
  ack(result: number, rule: Rule): void;
  /** Sends one new report of a function, or of the manager when `target` is absent; `correlation` answers a catalogue-status query. */
  report(message: Report, target: Rec | undefined, rule: Rule, correlation?: { request_id: number; session_id: number }): void;
  statustext(text: string, rule: Rule): void;
  after(ms: number, action: () => void): void;
}

interface StreamRule {
  message: Report;
  /** payload_id and function_id, and for PAYLOAD_RESOURCE its record selector, resource_id. */
  selectors: number[];
  intervalMs: number;
  installed: number;
  suspended: boolean;
}

const maxFrameBytes = (message: string) => {
  const format: string = mavlink20.map[mavlink20[`MAVLINK_MSG_ID_${message}`]].format;
  const size: Record<string, number> = { B: 1, b: 1, c: 1, s: 1, H: 2, h: 2, I: 4, i: 4, f: 4, Q: 8, q: 8, d: 8 };
  return FRAME_OVERHEAD + [...format.slice(1).matchAll(/(\d*)([a-zA-Z])/g)].reduce((n, [, count, c]) => n + (+count || 1) * size[c], 0);
};

export function streams(host: StreamHost) {
  const rules: StreamRule[] = [];
  let installs = 0;
  /** When the one-shot replies already accepted have drained from the spare budget. */
  let repliesUntil = 0;
  const timers = new Map<string, { intervalMs: number; generation: number }>();
  let generation = 0;
  /** Rule changes not yet reported, and when the next STATUSTEXT may go. */
  const unreported: string[] = [];
  let textAt = -Infinity;
  /** A rate-limited STATUSTEXT: the first change goes at once, later ones wait and go together. */
  const statustext = (text: string) => {
    unreported.push(text);
    if (unreported.length > 1) return; // already waiting
    const flush = () => {
      const texts = unreported.splice(0);
      if (!texts.length) return; // discarded by a restart meanwhile
      textAt = host.now() + STATUSTEXT_MS;
      host.statustext(texts.length === 1 ? texts[0] : `${texts.length} stream rules suspended or resumed`, STREAM_RULES.suspended);
    };
    if (host.now() >= textAt) flush();
    else host.after(textAt - host.now(), flush);
  };

  const budget = () => (host.bitsPerSecond() / BITS_PER_BYTE) * BUDGET_SHARE; // bytes/s
  const matches = ([p, f, r]: number[], t: Rec) => (!p || p === t.payloadId) && (!f || f === t.functionId) && (!r || r === t.recordId);
  /** Every record of a report: one per function, or for a recorded report one per resource, inhibition or measurement. */
  const inventory = (message: Report): Rec[] => host.functions().flatMap((t) => {
    const ids = message === 'PAYLOAD_RESOURCE' ? (t.resourceId ? [t.resourceId] : [])
      : message === 'PAYLOAD_INHIBIT' ? t.inhibitIds ?? [] : message === 'PAYLOAD_MEASUREMENT' ? t.measurementIds ?? [] : [undefined];
    return ids.map((recordId) => ({ payloadId: t.payloadId, functionId: t.functionId, recordId }));
  });
  /** Each record a report covers, keyed, with the rules that match it. */
  const records = (message: Report, active: StreamRule[]) =>
    (message === 'PAYLOAD_CATALOGUE_STATUS' ? [undefined] : inventory(message)).map((t) => ({
      key: `${message}:${t ? `${t.payloadId}/${t.functionId}/${t.recordId ?? ''}` : 'manager'}`, target: t,
      intervalMs: Math.min(...active.filter((r) => r.message === message && (!t || matches(r.selectors, t))).map((r) => r.intervalMs)),
    }));
  /** Worst-case load of a schedule in bytes/s: every record at its shortest matching interval. */
  const load = (active: StreamRule[]) =>
    REPORTS.reduce((sum, m) => sum + records(m, active).reduce((s, r) => s + (isFinite(r.intervalMs) ? maxFrameBytes(m) * 1000 / r.intervalMs : 0), 0), 0);
  const active = () => rules.filter((r) => !r.suspended);
  const same = (a: StreamRule, message: Report, s: number[]) => a.message === message && a.selectors.join() === s.join();
  const describe = (r: StreamRule) => `${r.message.slice(8)} ${r.selectors.map((s) => s || '*').join('/')} ${r.intervalMs}ms`;

  /** Starts, changes or stops each record's schedule to match the active rules. */
  function reschedule() {
    const wanted = new Map(REPORTS.flatMap((m) => records(m, active())).filter((r) => isFinite(r.intervalMs)).map((r) => [r.key, r]));
    for (const key of timers.keys()) if (!wanted.has(key)) timers.delete(key);
    for (const [key, r] of wanted) {
      if (timers.get(key)?.intervalMs === r.intervalMs) continue;
      const timer = { intervalMs: r.intervalMs, generation: ++generation };
      timers.set(key, timer);
      const message = key.split(':')[0] as Report;
      const tick = () => {
        if (timers.get(key) !== timer) return;
        host.report(message, r.target, STREAM_RULES.scheduled);
        host.after(timer.intervalMs, tick);
      };
      host.after(timer.intervalMs, tick);
    }
  }

  /** Suspends whole rules until the schedule fits the budget, or else resumes those whose whole reservation fits. */
  function rebalance() {
    const breadth = (r: StreamRule) => r.selectors.filter((s) => !s).length;
    if (load(active()) > budget()) {
      while (load(active()) > budget()) {
        const victim = active().sort((a, b) => breadth(b) - breadth(a) || b.installed - a.installed)[0];
        victim.suspended = true;
        statustext(`${describe(victim)} suspended`);
      }
    } else {
      for (const r of rules.filter((r) => r.suspended).sort((a, b) => breadth(a) - breadth(b) || a.installed - b.installed)) {
        if (load([...active(), r]) > budget()) continue;
        r.suspended = false;
        statustext(`${describe(r)} resumed`);
      }
    }
    reschedule();
  }

  return {
    /** Answers one COMMAND_LONG addressed to this manager. */
    command(m: any) {
      const { DENIED, FAILED, ACCEPTED, UNSUPPORTED, TEMPORARILY_REJECTED } = {
        DENIED: mavlink20.MAV_RESULT_DENIED, FAILED: mavlink20.MAV_RESULT_FAILED, ACCEPTED: mavlink20.MAV_RESULT_ACCEPTED,
        UNSUPPORTED: mavlink20.MAV_RESULT_UNSUPPORTED, TEMPORARILY_REJECTED: mavlink20.MAV_RESULT_TEMPORARILY_REJECTED,
      };
      const query = m.command === mavlink20.MAV_CMD_REQUEST_MESSAGE;
      if (!query && m.command !== mavlink20.MAV_CMD_SET_MESSAGE_INTERVAL) return host.ack(UNSUPPORTED, RULES.unsupported);
      const message = mavlink20.map[m.param1] && (new mavlink20.map[m.param1].type()._name as Report);
      if (!REPORTS.includes(message) || (!host.catalogue && ['PAYLOAD_INHIBIT', 'PAYLOAD_MEASUREMENT'].includes(message))) {
        // PAYLOAD_INHIBIT and PAYLOAD_MEASUREMENT need a catalogue.
        return Number.isInteger(m.param1) ? host.ack(UNSUPPORTED, RULES.unsupported) : host.ack(DENIED, STREAM_RULES.denied);
      }
      const whole = (v: number, max: number) => Number.isInteger(v) && v >= 0 && v <= max;
      const nanAsZero = (v: number) => (Number.isNaN(v) ? 0 : v);
      // Selectors and unused parameters by command (GP's selector table), NaN read as 0 where SET_MESSAGE_INTERVAL allows it.
      const [s1, s2, s3, u1, u2] = query
        ? [m.param2, m.param3, m.param4, m.param5, m.param6]
        : [m.param3, m.param4, nanAsZero(m.param5), nanAsZero(m.param6), 0];
      const catalogue = message === 'PAYLOAD_CATALOGUE_STATUS';
      const valid = catalogue
        ? s1 === 0 && s2 === 0 && (query ? whole(s3, MAX_CORRELATION) && s3 > 0 && whole(u1, MAX_CORRELATION) && u1 > 0 && u2 === 0 : s3 === 0 && u1 === 0)
        // A nonzero function_id needs a nonzero payload_id (the XML); the results table names no row for it, so the simulator reads it as out of range.
        // A recorded report has a record selector (resource_id, inhibit_id, measurement_id), which needs both of the others.
        : whole(s1, MAX_SELECTOR) && whole(s2, MAX_SELECTOR) && !(s2 && !s1) && u1 === 0 && u2 === 0
          && (RECORDED.includes(message) ? whole(s3, MAX_SELECTOR) && !(s3 && !s2) : s3 === 0);
      const interval = m.param2;
      if (!valid || m.param7 !== 0 || (!query && !(Number.isInteger(interval) && interval >= -1))) return host.ack(DENIED, STREAM_RULES.denied);

      const selectors = RECORDED.includes(message) ? [s1, s2, s3] : [s1, s2];
      const fns = host.functions();
      const named = (!s1 || fns.some((t) => t.payloadId === s1)) && (!s2 || fns.some((t) => t.payloadId === s1 && t.functionId === s2))
        && (!s3 || catalogue || inventory(message).some((t) => t.payloadId === s1 && t.functionId === s2 && t.recordId === s3));
      if (!catalogue && !named && (query || interval !== -1)) return host.ack(FAILED, STREAM_RULES.failed);
      if (query) {
        if (catalogue) {
          // A single frame of protocol traffic, carried by the reserve: never refused for budget.
          host.ack(ACCEPTED, RULES.accepted);
          return host.report(message, undefined, RULES.catalogueStatus, { request_id: s3, session_id: u1 });
        }
        const targets = inventory(message).filter((t) => matches(selectors, t));
        const spare = budget() - load(active());
        const finish = Math.max(host.now(), repliesUntil) + (targets.length * maxFrameBytes(message) * 1000) / spare;
        if (targets.length && (spare <= 0 || finish > host.now() + REPLY_WINDOW_MS)) return host.ack(TEMPORARILY_REJECTED, STREAM_RULES.overBudget);
        if (targets.length) repliesUntil = finish;
        host.ack(ACCEPTED, RULES.accepted);
        for (const t of targets) host.report(message, t, REPLY_RULES[message as Report] ?? RULES.stateQuery);
        return;
      }

      const existing = rules.findIndex((r) => same(r, message, selectors));
      if (interval > 0) {
        const rule: StreamRule = { message, selectors, intervalMs: interval / 1000, installed: ++installs, suspended: false };
        if (load([...active().filter((r) => !same(r, message, selectors)), rule]) > budget()) return host.ack(TEMPORARILY_REJECTED, STREAM_RULES.overBudget);
        if (existing >= 0) rules.splice(existing, 1);
        rules.push(rule);
      } else if (existing >= 0) {
        // -1 removes the identical rule; 0 restores the default, which for every rule here is no schedule (the simulator's reading).
        rules.splice(existing, 1);
      }
      host.ack(ACCEPTED, STREAM_RULES.ruleChanged);
      rebalance();
    },
    /** The link's capacity changed: suspend or resume rules. */
    capacityChanged: rebalance,
    /** A restart discards every rule and its schedule. */
    discard() {
      rules.length = 0;
      timers.clear();
      unreported.length = 0;
    },
  };
}
