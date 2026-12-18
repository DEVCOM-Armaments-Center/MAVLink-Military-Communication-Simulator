// The Learn and Build tours: a few pointers, one at a time, each beside the part of the tab that it explains.
// A modal <dialog>: the browser keeps the keyboard in it, closes it on Escape, and puts the focus back.
import { $, store } from './dom.ts';

/** Each pointer: the part of the tab that it shows, its title and its text. */
type Pointer = [part: string, title: string, text: string];
const LEARN: Pointer[] = [
  ['#lessons', 'Select a Lesson', 'Each Lesson shows one part of the protocol. Start at Lesson 1. "More cases" under a Lesson shows other cases of the same part.'],
  ['.lesson-controls', 'Control the Lesson', 'The Lesson shows one message at a time. Push Pause to stop, and Back or Next to move one step. Move Speed to change the time between steps. Select Quiz to test yourself at each step.'],
  ['#learn-diagram', 'Read the diagram', 'Each arrow is one message, from its sender to its receiver. The note under the arrow tells why the message is sent. The ring in the note shows the time to the next step.'],
  ['#learn-detail-pane', 'Read the fields', 'Details shows the fields of the message. "Look at" names the important fields. Open "Why: the rule" to read the rule in the specification.'],
  ['#tab-build', 'Make your own Project', 'Select Build to make your own Project with blocks. To see this tour again, select "Show the tour" above the diagram.'],
];
const BUILD: Pointer[] = [
  ['#blocks', 'Drag a block', 'Select a group on the left side of this area, for example Manager. Drag a block from the group into the block that contains it. A block connects only where the protocol permits it.'],
  ['#steps [data-step="2"]', 'Put Functions in a Payload', 'Go to step 2, Payloads. Put each Function block into a Payload block. Put a Device block into a Function to set how the Device answers.'],
  ['.toolbar .playback', 'Run the Project', 'Push Play to start the run. Push Next to show one message at a time. The run starts again each time you change a block.'],
  ['.toolbar .menus', 'Use the tools', 'Faults starts a Connector Fault during the run. Vehicle sets the Router, the link speed and the landed state. Share exports the Project or copies a link to it. To see this tour again, select "Show the tour" above the blocks.'],
];
const TOURS = { learn: LEARN, build: BUILD };
const GAP = 8;

const dialog = $('tour') as HTMLDialogElement;
const back = $('tour-back') as HTMLButtonElement;
const next = $('tour-next') as HTMLButtonElement;
let at = 0;
let POINTERS = BUILD;
let ended: (() => void) | undefined;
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
dialog.onclose = () => { part?.classList.remove('tour-target'); ended?.(); ended = undefined; };
addEventListener('resize', () => { if (dialog.open) place(); });

/** Starts a tab's tour; with `firstEntry`, only when this browser has not shown it. Calls `then` when it ends. Tells if it started. */
export function tour(name: keyof typeof TOURS, firstEntry = false, then?: () => void) {
  const seen = `payload-connector-sim:${name}-tour`;
  if (firstEntry && store.get(seen) !== null) return false;
  store.set(seen, '1');
  POINTERS = TOURS[name];
  ended = then;
  show(0);
  return true;
}
