// Lesson steps: what Learn plays. A Lesson's text is matched to its Scenario's run, and each
// message (or MAVLink FTP transfer) becomes one step with its explanation and hold time.
import type { Result } from './engine.ts';

/** Text for one message: the `nth` (from 1) message of this name from this sender (to this receiver). */
export interface MessageText { name: string; from: string; to?: string; nth?: number; what: string; why?: string; lookAt?: string[] }

/** One Scenario of a Lesson, with the text for its run. */
export interface LessonPart { scenario: string; messages: MessageText[] }

/** A Lesson file (lessons/*.json, lesson.schema.json). `then` plays more Scenarios after the first, in order. */
export interface Lesson extends LessonPart { title: string; description?: string; order?: number; parent?: string; then?: LessonPart[] }

/** The Scenarios a Lesson plays, in order. */
export const lessonParts = (lesson: Lesson): LessonPart[] => [lesson, ...(lesson.then ?? [])];

export interface Step {
  /** Log indices: one message, or every frame of a MAVLink FTP transfer. */
  entries: number[];
  what?: string;
  /** The written Why, else the rule text; none on a brief step. */
  why?: string;
  lookAt: string[];
  /** A renewal or a MAVLink FTP transfer: one line, a short hold. */
  brief: boolean;
  holdMs: number;
  /** Simulated time since the previous step. */
  deltaMs: number;
}

export const MIN_HOLD_MS = 3000;
export const BRIEF_HOLD_MS = 1200;
/** Reading time per word: a two-line Why holds about 5 to 6 s. */
const MS_PER_WORD = 170;

const words = (t = '') => t.split(/\s+/).filter(Boolean).length;
const firstSentence = (t: string) => t.match(/^.*?\.(?=\s|$)/)?.[0] ?? t;

/** The steps to play for one Scenario of a Lesson, and the Lesson text that points at nothing in its run. */
export function lessonSteps(lesson: LessonPart, { log }: Pick<Result, 'log'>) {
  const problems: string[] = [];
  const written = new Map<number, MessageText>();
  for (const m of lesson.messages) {
    const nth = m.nth ?? 1;
    const at = log.map((e, i) => [e, i] as const).filter(([e]) => e.name === m.name && e.from === m.from && (!m.to || e.to[0] === m.to))[nth - 1]?.[1];
    const which = `${m.name} #${nth} from ${m.from}${m.to ? ` to ${m.to}` : ''}`;
    if (at === undefined) { problems.push(`text for ${which}: the run does not send this message`); continue; }
    for (const f of m.lookAt ?? []) if (!(f in log[at].fields)) problems.push(`text for ${which}: "Look at" field ${f} is not in this message`);
    written.set(at, m);
  }
  const steps: Step[] = [];
  let lastMs = 0;
  log.forEach((e, i) => {
    if (e.transfer !== undefined && log.findIndex((x) => x.transfer === e.transfer) !== i) return; // a transfer is one step, at its first frame
    const entries = e.transfer === undefined ? [i] : log.flatMap((x, j) => (x.transfer === e.transfer ? [j] : []));
    const text = entries.map((j) => written.get(j)).find(Boolean);
    // A renewal: an earlier message had this name, sender and receiver, and the author gave this one no Why.
    const renewal = !text?.why && log.slice(0, i).some((x) => x.name === e.name && x.from === e.from && x.to[0] === e.to[0]);
    const brief = e.transfer !== undefined || renewal;
    const what = brief ? text?.what ?? firstSentence(e.rule.text) : text?.what;
    const why = brief ? undefined : text?.why ?? e.rule.text;
    steps.push({
      entries, what, why, brief, lookAt: text?.lookAt ?? [],
      holdMs: brief ? BRIEF_HOLD_MS : Math.max(MIN_HOLD_MS, (words(what) + words(why)) * MS_PER_WORD),
      deltaMs: e.receivedMs - lastMs,
    });
    lastMs = log[entries.at(-1)!].receivedMs;
  });
  return { steps, problems };
}
