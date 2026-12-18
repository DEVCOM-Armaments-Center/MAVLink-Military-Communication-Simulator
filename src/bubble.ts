// The Bubble: the one explanation on the diagram, anchored under the arrow of the selected row.
import { el } from './dom.ts';
import type { Result } from './engine.ts';
import type { Step } from './lesson.ts';
import { row, rowText } from './view.ts';

/** The simulated time since the last step, as the Bubble shows it. */
export const sinceLast = (ms: number) => (ms < 1000 ? `+${Math.round(ms)} ms` : `+${(ms / 1000).toFixed(1)} s`);

/** The hold on show: the next step comes `ms` after `start`, and `done` of the hold had gone by at `start`. */
let hold: { box: HTMLElement; start: number; ms: number; done: number } | undefined;

/** Starts the Bubble's timer circle in `box`: the next step comes in `ms`, with `done` (0 to 1) of the hold gone by. No `ms` (paused, held or last step) hides it. */
export function timeBubble(box: HTMLElement, ms?: number, done = 0) {
  hold = ms ? { box, start: performance.now(), ms, done } : undefined;
  spin(box);
}

/** Runs the timer circle of the Bubble in `box` from the hold on show, also after the Bubble is drawn again. */
function spin(box: HTMLElement) {
  const ring = box.querySelector<SVGCircleElement>('.bubble .timer circle:last-child');
  if (!ring) return;
  ring.ownerSVGElement!.style.visibility = hold?.box === box ? '' : 'hidden';
  ring.getAnimations().forEach((a) => a.cancel());
  if (hold?.box === box) ring.animate([{ strokeDashoffset: hold.done }, { strokeDashoffset: 1 }], { duration: hold.ms, fill: 'forwards' }).currentTime = performance.now() - hold.start;
}

/** What the Bubble names: the row's message, a MAVLink FTP transfer, or a group of messages. */
function title(step: Step, { log, transfers }: Pick<Result, 'log' | 'transfers'>) {
  const e = log[step.entries[0]];
  if (e.transfer !== undefined) return `MAVLink FTP ${transfers[e.transfer].path}`;
  return rowText(row(e));
}

/** Shows the Bubble for `step` of `result` under the selected row of the diagram in `box`; `tag` says what caused its message. */
export function showBubble(box: HTMLElement, step: Step, result: Pick<Result, 'log' | 'transfers'>, details: () => void, tag?: string) {
  box.querySelector('.bubble')?.remove();
  const row = box.querySelector('.row.selected');
  if (!row) return;
  const name = title(step, result);
  const at = (row.querySelector('line') ?? row.querySelector('text:not(.time)'))!.getBoundingClientRect();
  const frame = box.getBoundingClientRect();
  const b = el('div', { className: `bubble${step.brief ? ' brief' : ''}`, role: 'region', ariaLabel: `About ${name}` },
    el('div', { className: 'bubble-head' }, el('strong', { textContent: name }), el('span', { className: 'meta' }, ...(step.count > 1 && result.log[step.entries[0]].transfer === undefined ? [el('span', { className: 'chip', title: 'How many times the run sent this message, up to this step', textContent: `Sent ${step.count} times${step.entries.length > 1 ? ` (${step.entries.length} here)` : ''}` })] : []),
      el('span', { className: 'chip', title: 'Simulated time after the previous message', textContent: sinceLast(step.deltaMs) }),
      el('span', { className: 'timer', title: 'Time before the next step', innerHTML: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" pathLength="1"/><circle cx="8" cy="8" r="6" pathLength="1"/></svg>' }))),
    ...(tag ? [el('p', { className: 'tag', textContent: tag })] : []),
    ...(step.what ? [el('p', { textContent: step.what })] : []),
    ...(step.why ? [el('p', { className: 'why', textContent: step.why })] : []),
    el('button', { type: 'button', className: 'link', textContent: 'Details', onclick: details }),
  );
  box.append(b);
  spin(box);
  // Under the row, starting at the arrow, inside the pane; the tip points at the arrow's middle.
  const left = Math.max(8, Math.min(at.left - frame.left, box.clientWidth - b.offsetWidth - 8));
  b.style.left = `${left}px`;
  b.style.top = `${row.getBoundingClientRect().bottom - frame.top + box.scrollTop + 6}px`;
  b.style.setProperty('--tip', `${Math.max(12, Math.min(b.offsetWidth - 24, at.left + at.width / 2 - frame.left - left - 6))}px`);
  b.scrollIntoView({ block: 'nearest' });
  row.scrollIntoView({ block: 'nearest' }); // a Bubble taller than the pane never hides its arrow under the lane names
}
