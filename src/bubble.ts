// The Bubble: the one explanation on the diagram, anchored under the arrow of the selected row.
import { el } from './dom.ts';
import type { Result } from './engine.ts';
import type { Step } from './lesson.ts';
import { row, rowText } from './view.ts';

/** The simulated time since the last step, as the Bubble shows it. */
export const sinceLast = (ms: number) => (ms < 1000 ? `+${Math.round(ms)} ms` : `+${(ms / 1000).toFixed(1)} s`);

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
    el('div', { className: 'bubble-head' }, el('strong', { textContent: name }), ...(step.count > 1 && result.log[step.entries[0]].transfer === undefined ? [el('span', { className: 'chip', title: 'How many times the run sent this message, up to this step', textContent: `Sent ${step.count} times${step.entries.length > 1 ? ` (${step.entries.length} here)` : ''}` })] : []),
      el('span', { className: 'chip', title: 'Simulated time after the previous message', textContent: sinceLast(step.deltaMs) })),
    ...(tag ? [el('p', { className: 'tag', textContent: tag })] : []),
    ...(step.what ? [el('p', { textContent: step.what })] : []),
    ...(step.why ? [el('p', { className: 'why', textContent: step.why })] : []),
    el('button', { type: 'button', className: 'link', textContent: 'Details', onclick: details }),
  );
  box.append(b);
  // Under the row, starting at the arrow, inside the pane; the tip points at the arrow's middle.
  const left = Math.max(8, Math.min(at.left - frame.left, box.clientWidth - b.offsetWidth - 8));
  b.style.left = `${left}px`;
  b.style.top = `${row.getBoundingClientRect().bottom - frame.top + box.scrollTop + 6}px`;
  b.style.setProperty('--tip', `${Math.max(12, Math.min(b.offsetWidth - 24, at.left + at.width / 2 - frame.left - left - 6))}px`);
  b.scrollIntoView({ block: 'nearest' });
  row.scrollIntoView({ block: 'nearest' }); // a Bubble taller than the pane never hides its arrow under the lane names
}
