// Learn's addresses and saved progress: where a link or a return visit opens a Lesson.
import type { Outcome } from './quiz.ts';

/** The address of a Lesson step (from 1), for a link from a document. */
export const lessonAddress = (lesson: string, step: number) => `#lesson=${lesson}&step=${step}`;

const stepNumber = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : 1);

/** The Lesson and step that an address names; none when it names no Lesson. */
export function parseAddress(hash: string): { lesson: string; step: number } | undefined {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const lesson = q.get('lesson');
  return lesson ? { lesson, step: stepNumber(Number(q.get('step'))) } : undefined;
}

/**
 * What the browser keeps between visits: the Lesson and step (from 1) last on show, the finished Lessons,
 * the Quiz setting and each answered question's outcome, by `lesson:question`.
 */
export interface Progress { lesson?: string; step: number; done: string[]; quiz: boolean; answers: Record<string, Outcome> }

/** The kept progress from its stored text; a store that is damaged or absent is no progress. */
export function readProgress(raw: string | null): Progress {
  let kept: any;
  try {
    kept = JSON.parse(raw ?? 'null');
  } catch {}
  return {
    ...(typeof kept?.lesson === 'string' && { lesson: kept.lesson }),
    step: stepNumber(kept?.step),
    done: Array.isArray(kept?.done) ? kept.done.filter((d: unknown) => typeof d === 'string') : [],
    quiz: kept?.quiz === true,
    answers: Object.fromEntries(Object.entries(kept?.answers ?? {}).filter(([, a]) => a === 'right' || a === 'wrong')) as Record<string, Outcome>,
  };
}

/**
 * Where Learn opens. A link to a step holds that step for its reader; a return visit (or a reload,
 * where the address is the saved step) plays on from the saved step; a first visit plays `first`.
 */
export function startAt(hash: string, saved: Progress, known: (lesson: string) => boolean, first: string): { lesson: string; step: number; hold: boolean } {
  const link = parseAddress(hash);
  const kept = saved.lesson !== undefined && known(saved.lesson) ? { lesson: saved.lesson, step: saved.step } : { lesson: first, step: 1 };
  if (!link || !known(link.lesson)) return { ...kept, hold: false };
  return { ...link, hold: link.lesson !== saved.lesson || link.step !== saved.step };
}
