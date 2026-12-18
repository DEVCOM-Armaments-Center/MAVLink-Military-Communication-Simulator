// Lesson steps: what Learn plays. A Lesson's text is matched to its Scenario's run, and each
// message (or MAVLink FTP transfer) becomes one step with its explanation and hold time.
import type { LogEntry, Result } from './engine.ts';
import { ROUTER } from './router.ts';
import { row, rowText } from './view.ts';

/** A Quiz mode question, asked before its message: `choices[answer]` names that message. */
export interface Question { question: string; choices: string[]; answer: number; hint: string; reason: string }

/** Text for one message: the `nth` (from 1) message of this name from this sender (to this receiver). */
export interface MessageText { name: string; from: string; to?: string; nth?: number; what: string; why?: string; lookAt?: string[]; quiz?: Question }

/** One Scenario of a Lesson, with the text for its run. */
export interface LessonPart { scenario: string; messages: MessageText[] }

/** A Lesson file (lessons/*.json, lesson.schema.json). `then` plays more Scenarios after the first, in order. */
export interface Lesson extends LessonPart { title: string; description?: string; order?: number; parent?: string; then?: LessonPart[] }

/** The Scenarios a Lesson plays, in order. */
export const lessonParts = (lesson: Lesson): LessonPart[] => [lesson, ...(lesson.then ?? [])];

export interface Step {
  /** Log indices: one message, every frame of a MAVLink FTP transfer, or unwritten renewals and forwards in a row. */
  entries: number[];
  what?: string;
  /** The written Why, else the rule text; none on a brief step. */
  why?: string;
  lookAt: string[];
  /** A renewal, a forward or a MAVLink FTP transfer: a short hold. */
  brief: boolean;
  /** How many times the run has sent this message (same row, same parties) up to the end of the step. */
  count: number;
  holdMs: number;
  /** Simulated time since the previous step. */
  deltaMs: number;
  quiz?: Question;
}

export const MIN_HOLD_MS = 3000;
export const BRIEF_HOLD_MS = 1200;
/** Reading time per word: a two-line Why holds about 5 to 6 s. */
const MS_PER_WORD = 170;

const words = (t = '') => t.split(/\s+/).filter(Boolean).length;
const firstSentence = (t: string) => t.match(/^.*?\.(?=\s|$)/)?.[0] ?? t;

/**
 * The steps to play for a run, with the text of one Scenario of a Lesson, and the Lesson text that points at
 * nothing in the run. Without a Lesson (Build), every step has the rule text.
 */
export function lessonSteps({ log }: Pick<Result, 'log'>, lesson?: LessonPart) {
  const problems: string[] = [];
  const written = new Map<number, MessageText>();
  for (const m of lesson?.messages ?? []) {
    const nth = m.nth ?? 1;
    const at = log.map((e, i) => [e, i] as const).filter(([e]) => e.name === m.name && e.from === m.from && (!m.to || e.to[0] === m.to))[nth - 1]?.[1];
    const which = `${m.name} #${nth} from ${m.from}${m.to ? ` to ${m.to}` : ''}`;
    if (at === undefined) { problems.push(`text for ${which}: the run does not send this message`); continue; }
    for (const f of m.lookAt ?? []) if (!(f in log[at].fields)) problems.push(`text for ${which}: "Look at" field ${f} is not in this message`);
    // A choice starts with the message name; the correct one must name the message that comes next.
    const correct = m.quiz?.choices[m.quiz.answer];
    if (m.quiz && correct?.split(/[\s:]/)[0] !== m.name) problems.push(`text for ${which}: the correct choice ${correct === undefined ? `${m.quiz.answer} is not a choice` : `"${correct}" is not this message`}`);
    written.set(at, m);
  }
  const steps: Step[] = [];
  let lastMs = 0;
  let lastWritten = -1;
  const full = new Set<number>(); // log entries that played as a full step
  let grouping = false; // the last step holds unwritten repeats of one message, and the next repeat joins it
  const said = new Map<string, MessageText>(); // the text a message had when it last played in full
  const seen = new Map<string, number>();
  const keyOf = (e: LogEntry) => `${e.from}>${e.to[0]} ${rowText(row(e))}`;
  log.forEach((e, i) => {
    const key = keyOf(e);
    seen.set(key, (seen.get(key) ?? 0) + 1);
    if (e.transfer !== undefined && log.findIndex((x) => x.transfer === e.transfer) !== i) return; // a transfer is one step, at its first frame
    const entries = e.transfer === undefined ? [i] : log.flatMap((x, j) => (x.transfer === e.transfer ? [j] : []));
    const text = entries.map((j) => written.get(j)).find(Boolean);
    // A renewal: an earlier message showed the same row (name and cue) between the same parties, the author gave this one
    // no Why, and it does not answer a message that played in full (that reply is new to the visitor).
    const shown = rowText(row(e));
    const renewal = !text?.why && !(typeof e.cause === 'number' && full.has(e.cause))
      && log.slice(0, i).some((x) => x.name === e.name && x.from === e.from && x.to[0] === e.to[0] && rowText(row(x)) === shown);
    // A forward: the Router sends on, unchanged, a frame that it received.
    const frame = String(e.frame);
    const forward = !text && log.slice(0, i).some((x) => x.to.includes(e.from) && String(x.frame) === frame);
    const brief = e.transfer !== undefined || renewal || forward;
    if (brief && !text && e.transfer === undefined) {
      // Unwritten renewals and forwards in a row pass as one step, so that a long run stays short.
      const g = steps.at(-1);
      if (grouping && g && keyOf(log[g.entries[0]]) === key) {
        g.entries.push(i);
        g.count = seen.get(key)!;
        lastMs = e.receivedMs;
        return;
      }
      grouping = true;
    } else grouping = false;
    // A repeat keeps the What it had when it played in full, so the visitor never has to go back for it. Not its Why:
    // that tells why that one message was sent, and the cause tag tells it for this one.
    const before = brief && !text && e.transfer === undefined ? said.get(key) : undefined;
    const what = text?.what ?? (before?.what || (brief ? firstSentence(e.rule.text) : undefined));
    const why = brief ? text?.why : text?.why ?? e.rule.text;
    if (text) lastWritten = steps.length;
    if (!brief) {
      entries.forEach((j) => full.add(j));
      said.set(key, { ...text, name: e.name, from: e.from, what: what ?? '', why });
    }
    steps.push({
      entries, what, why, brief, count: seen.get(key)!, lookAt: text?.lookAt ?? before?.lookAt ?? [], quiz: text?.quiz,
      holdMs: brief ? BRIEF_HOLD_MS : Math.max(MIN_HOLD_MS, (words(what) + words(why)) * MS_PER_WORD),
      deltaMs: e.receivedMs - lastMs,
    });
    lastMs = e.receivedMs; // a transfer's later frames arrive among the next steps: count from its first
  });
  // A Lesson ends at its last written message; what follows only repeats.
  if (lastWritten >= 0) steps.length = lastWritten + 1;
  return { steps, problems };
}

/** The step (from 1, after `offset` earlier steps) that shows log entry `i`. */
const stepNo = (steps: Step[], i: number, offset: number) => offset + steps.findIndex((s) => s.entries.includes(i)) + 1;

/** The Bubble's tag line: what made the sender of the step's first message send it. None for a note or a group of messages. */
export function causeTag(step: Step, steps: Step[], { log, parties }: Pick<Result, 'log' | 'parties'>, offset = 0) {
  const e = log[step.entries[0]];
  if (!e.to.length || (e.transfer === undefined && step.entries.length > 1)) return undefined;
  if (typeof e.cause === 'string') return `Cause: ${e.cause}`;
  // A Client asks; what it sends after a received message follows from it, but answers nothing.
  const verb = ({ Client: 'Sent because of', Router: 'Forwards' } as Record<string, string>)[parties.find((p) => p.id === e.from)?.role ?? ''] ?? 'Answers';
  return `${verb} step ${stepNo(steps, e.cause, offset)}`;
}

/** Each written Why that says "answers step N" of a message whose cause is another step, or no message. */
export function wrongAnswers(steps: Step[], { log }: Pick<Result, 'log'>, offset = 0) {
  // Through a Router, a reply answers the hop it received, and also the request that hop forwards.
  const unforwarded = (i: number) => { while (log[i].from === ROUTER && typeof log[i].cause === 'number') i = log[i].cause as number; return i; };
  return steps.flatMap((step, k) => {
    const said = step.why?.match(/\banswers (?:the \w+ (?:of|from) )?step (\d+)/i)?.[1];
    if (!said) return [];
    const i = step.entries[0];
    const cause = log[unforwarded(i)].cause;
    const at = `step ${offset + k + 1} (${log[i].name}): the Why says it answers step ${said}, but`;
    if (typeof cause === 'string') return [`${at} it was sent on its own: ${cause}`];
    const answered = [log[i].cause, cause, unforwarded(cause)].map((c) => typeof c === 'number' ? stepNo(steps, c, offset) : 0);
    return answered.includes(+said) ? [] : [`${at} it answers step ${answered[1]}`];
  });
}
