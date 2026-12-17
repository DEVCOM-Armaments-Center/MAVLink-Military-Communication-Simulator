// Checks a Scenario's checkpoints against a run: each must be met, in order, at or after
// the log entry that met the one before.
import type { Result } from './engine.ts';
import type { Checkpoint } from './project.ts';

export interface CheckpointResult {
  label: string;
  met: boolean;
  /** Index of the log entry that met it. */
  at?: number;
}

export function check(result: Result, checkpoints: Checkpoint[] = []): CheckpointResult[] {
  let from = 0;
  return checkpoints.map((c) => {
    const at = result.log.findIndex((e, i) => {
      if (i < from) return false;
      if ('belief' in c) return matches(e.beliefs[c.belief.client], c.belief.expect);
      const { name, from: sender, to, fields = {}, lost = false } = c.message;
      return e.name === name && !!e.lost === lost && (!sender || e.from === sender) && (!to || e.to.includes(to)) && matches(e.fields, fields);
    });
    // An absent message is met only once the run has ended without it; it moves nothing on.
    if ('message' in c && c.message.absent) {
      if (at < 0 && from !== Infinity) return { label: c.label, met: true, at: result.log.length - 1 };
      from = Infinity;
      return { label: c.label, met: false };
    }
    if (at < 0) {
      from = Infinity; // everything after a missed checkpoint is missed too
      return { label: c.label, met: false };
    }
    // A message checkpoint is met by its own entry; a belief can still hold at that same entry.
    from = 'belief' in c ? at : at + 1;
    return { label: c.label, met: true, at };
  });
}

/** Whether `actual` has every value in `expected`, recursively. */
export function matches(actual: any, expected: any): boolean {
  if (expected === null || typeof expected !== 'object') return actual === expected;
  return actual != null && typeof actual === 'object' && Object.entries(expected).every(([k, v]) => matches(actual[k], v));
}
