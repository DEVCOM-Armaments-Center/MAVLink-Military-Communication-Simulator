// The Build tour: four pointers, one at a time, each beside the part of Build that it explains.
// A modal <dialog>: the browser keeps the keyboard in it, closes it on Escape, and puts the focus back.
import { $ } from './dom.ts';

const SEEN = 'payload-connector-sim:build-tour';
/** Each pointer: the part of Build that it shows, its title and its text. */
const POINTERS: [part: string, title: string, text: string][] = [
  ['#blocks', 'Drag a block', 'Select a group on the left side of this area, for example Manager. Drag a block from the group into the block that contains it. A block connects only where the protocol permits it.'],
  ['#steps [data-step="2"]', 'Put Functions in a Payload', 'Go to step 2, Payloads. Put each Function block into a Payload block. Put a Device block into a Function to set how the Device answers.'],
  ['.toolbar .playback', 'Run the Project', 'Push Play to start the run. Push Next to show one message at a time. The run starts again each time you change a block.'],
  ['.toolbar .menus', 'Use the tools', 'Faults starts a Connector Fault during the run. Vehicle sets the Router, the link speed and the landed state. Share exports the Project or copies a link to it. To see this tour again, select "Show the tour" above the blocks.'],
];
const GAP = 8;

let seen = false;
try {
  seen = localStorage.getItem(SEEN) !== null;
} catch {} // site data blocked: the tour shows on the first entry of each visit

const dialog = $('tour') as HTMLDialogElement;
const back = $('tour-back') as HTMLButtonElement;
const next = $('tour-next') as HTMLButtonElement;
let at = 0;
let part: Element | null = null;

/** Puts the pointer under its part; beside it or above it when there is no room under. */
function place() {
  if (!part) return;
  const r = part.getBoundingClientRect();
  const { offsetWidth: w, offsetHeight: h } = dialog;
  const under = r.bottom + GAP + h <= innerHeight;
  const beside = !under && r.right + GAP + w <= innerWidth;
  const left = beside ? r.right + GAP : r.left;
  const top = under ? r.bottom + GAP : beside ? r.top : r.top - GAP - h;
  dialog.style.left = `${Math.max(GAP, Math.min(left, innerWidth - w - GAP))}px`;
  dialog.style.top = `${Math.max(GAP, Math.min(top, innerHeight - h - GAP))}px`;
}

function show(i: number) {
  at = i;
  const [selector, title, text] = POINTERS[i];
  part?.classList.remove('tour-target');
  part = document.querySelector(selector);
  part?.classList.add('tour-target');
  part?.scrollIntoView({ block: 'nearest' });
  $('tour-title').textContent = title;
  $('tour-text').textContent = text;
  $('tour-count').textContent = `${i + 1} of ${POINTERS.length}`;
  back.disabled = i === 0;
  next.disabled = i === POINTERS.length - 1;
  if (!dialog.open) dialog.showModal();
  place();
  (next.disabled ? $('tour-end') : next).focus();
}

back.onclick = () => show(at - 1);
next.onclick = () => show(at + 1);
$('tour-end').onclick = () => dialog.close();
dialog.onclose = () => part?.classList.remove('tour-target');
addEventListener('resize', () => { if (dialog.open) place(); });

/** Starts the Build tour; with `firstEntry`, only when this browser has not shown it. */
export function tour(firstEntry = false) {
  if (firstEntry && seen) return;
  seen = true;
  try {
    localStorage.setItem(SEEN, '1');
  } catch {} // site data blocked: see above
  show(0);
}
