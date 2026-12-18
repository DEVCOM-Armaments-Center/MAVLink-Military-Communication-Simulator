// The Bubble: the one explanation on the diagram, anchored under the arrow of the selected row.
import { el } from './dom.ts';
import type { Step } from './lesson.ts';

/** Shows the Bubble for `step` under the selected row of the diagram in `box`; `name` is the row's message name. */
export function showBubble(box: HTMLElement, step: Step, name: string, details: () => void) {
  box.querySelector('.bubble')?.remove();
  const row = box.querySelector('.row.selected');
  if (!row) return;
  const at = (row.querySelector('line') ?? row.querySelector('text:not(.time)'))!.getBoundingClientRect();
  const frame = box.getBoundingClientRect();
  const b = el('div', { className: `bubble${step.brief ? ' brief' : ''}`, role: 'region', ariaLabel: `About ${name}` },
    el('div', { className: 'bubble-head' }, el('strong', { textContent: name }), el('span', { className: 'chip', title: 'Simulated time since the previous message', textContent: `+${(step.deltaMs / 1000).toFixed(3)} s` })),
    ...(step.what ? [el('p', { textContent: step.what })] : []),
    ...(step.why ? [el('p', { className: 'why', textContent: step.why })] : []),
    ...(step.brief ? [] : [el('button', { type: 'button', className: 'link', textContent: 'Details', onclick: details })]),
  );
  box.append(b);
  // Under the row, starting at the arrow, inside the pane; the tip points at the arrow's middle.
  const left = Math.max(8, Math.min(at.left - frame.left, box.clientWidth - b.offsetWidth - 8));
  b.style.left = `${left}px`;
  b.style.top = `${row.getBoundingClientRect().bottom - frame.top + box.scrollTop + 6}px`;
  b.style.setProperty('--tip', `${Math.max(12, Math.min(b.offsetWidth - 24, at.left + at.width / 2 - frame.left - left - 6))}px`);
  b.scrollIntoView({ block: 'nearest' });
}
