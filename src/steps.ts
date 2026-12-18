// The Project editor: four steps along one path, each editing its part of the Project with blocks,
// with what stops the Project running listed above the blocks. The full form is an advanced view,
// folded, and rendered only while it is open.
import type { Selection } from './block-editor.ts';
import type { Project } from './project.ts';
import type { Rule } from './rules.ts';
import schema from '../project.schema.json';
import { $, el } from './dom.ts';
import { projectForm } from './editor.ts';
import { type Problem, byStep, plain, stepOf } from './problems.ts';

/** Each step: what to do, one short action a line, then one note on what the simulator does. */
const STEPS = [
  { name: 'Payload Manager', todo: ['Select an Example in the top bar, or start a new Project.', 'Put a Payload Manager in the Project block.', 'Set its MAVLink identity and its clock.'], note: 'The simulator adds a catalogue only when a feature uses one.' },
  { name: 'Payloads', todo: ['Add Payloads to a Payload Manager.', 'Add Functions to each Payload.', 'Set the type, the activation pattern and the flags of each Function.', 'To set how a Device answers, add a Device to its Function.'] },
  { name: 'Clients', todo: ['Add the Clients that operate the payloads.', 'Set the link speed in the Connector block.'], note: 'The settings of the Connector block contain the Router, the landed state of the vehicle and operator control.' },
  { name: 'Run', todo: ['Select a Scenario in the top bar.', 'Push Play. The messages show in the Diagram.'], note: 'You can also make your own Scenarios here. They are first in the Scenario list.' },
];
const NOUNS: Record<string, string> = { project: 'Project', manager: 'Payload Manager', function: 'Function', function_device: 'Device', device: 'Device', client: 'Client', connector: 'Connector and vehicle', scenario: 'Scenario' };

/** A reason the Project cannot run; a refusal carries the rule that forbids it. */
export type Blocker = Problem & { rule?: Rule };

type Blocks = { show(p: Project): void; step(n: number): void; mark(p: Problem[]): Problem[]; loose(): string[]; resize(): void };

export interface StepsContext {
  project(): Project;
  /** The blocks changed the Project. */
  edited(p: Project): void;
  /** The full form changed the Project in place. */
  formEdited(): void;
  /** Opens a refusal's rule in the detail area. */
  showRule(key: string, title: string, rule: Rule): void;
  /** Step 4's Next: the focus goes to Play. */
  toRun(): void;
}

export function stepsEditor(ctx: StepsContext) {
  let stepNo = 1;
  let problems: Blocker[] = [];
  let blocks: Blocks | undefined;
  let showErrors: ReturnType<typeof projectForm>['showErrors'] = () => [];

  function setStep(n: number, scroll = false) {
    stepNo = n;
    for (const b of document.querySelectorAll<HTMLButtonElement>('#steps button')) {
      if (+b.dataset.step! === n) b.setAttribute('aria-current', 'step');
      else b.removeAttribute('aria-current');
    }
    const { todo, note } = STEPS[n - 1];
    $('step-lead').replaceChildren(el('ol', {}, ...todo.map((t) => el('li', { textContent: t }))), ...(note ? [el('p', { className: 'muted', textContent: note })] : []));
    $('step-start').hidden = n !== 1;
    $('step-back').hidden = n === 1;
    $('step-next').textContent = n < 4 ? `Next: ${STEPS[n].name}` : 'Go to the Play button';
    blocks?.step(n);
    showProblems();
    if (scroll) $('project').scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  /** Each problem on its block, and all of them above the blocks with a way to their step, this step's first; counted on each step. */
  function showProblems() {
    blocks?.mark(problems);
    const homes = blocks?.loose() ?? [];
    const loose = homes.length;
    for (const b of document.querySelectorAll<HTMLButtonElement>('#steps button')) {
      const count = problems.filter((p) => stepOf(p.path) === +b.dataset.step!).length + (+b.dataset.step! === stepNo ? loose : 0);
      b.querySelector('.chip')!.textContent = count ? `${count} ${count === 1 ? 'error' : 'errors'}` : '';
    }
    const list = byStep(problems, stepNo).map((p, i) => {
      const n = stepOf(p.path);
      const text = plain(p, ctx.project());
      const go = el('button', { type: 'button', className: 'item' }, el('span', { className: 'label', textContent: text }), el('span', { className: 'chip bad', textContent: n === stepNo ? 'This step' : `Step ${n}` }));
      go.onclick = () => {
        if (n !== stepNo) setStep(n, true);
        if (p.rule) ctx.showRule(`refusal ${i}`, text, p.rule);
      };
      return el('li', {}, go);
    });
    if (loose) list.push(el('li', { className: 'loose', textContent: `${loose === 1 ? 'One block is' : `${loose} blocks are`} not connected. The run does not include ${loose === 1 ? 'it' : 'them'}. ${[...new Set(homes)].join(' ')}` }));
    $('cannot-run-title').textContent = problems.length ? 'Cannot run yet' : 'Blocks to connect';
    $('step-problems').replaceChildren(...list);
    $('cannot-run').hidden = !list.length;
  }

  /** A block's settings: the keys of its schema it does not show itself. */
  function blockSettings(s: Selection | null) {
    const host = $('block-settings');
    const say = (text: string) => host.replaceChildren(el('p', { className: 'muted small', textContent: text }));
    if (!s) return say('To edit the settings of a block, select the block.');
    const only = s.schema;
    if (!only) return say('All the settings of this block are on the block.');
    const render = () => host.replaceChildren(projectForm(only, s.data, (structural) => { s.save(s.data); if (structural) render(); }, `${NOUNS[s.type] ?? 'Step'} settings`).form);
    render();
  }

  /** Renders the full form for the Project, while it is open; adding or removing items renders it again. */
  let formTimer = 0;
  function renderForm() {
    if (!($('advanced') as HTMLDetailsElement).open) return void (showErrors = () => []);
    const f = projectForm(schema, ctx.project() as any, (structural) => {
      if (structural) renderForm();
      ctx.formEdited();
      clearTimeout(formTimer);
      formTimer = window.setTimeout(() => blocks?.show(ctx.project()), 300); // the blocks show what the form wrote
    });
    showErrors = f.showErrors;
    $('editor').replaceChildren(f.form);
  }

  // Blocks: loaded on first use, so that Blockly stays out of the main bundle; the page asks for them at once.
  async function loadBlocks() {
    const loaded = await import('./block-editor.ts').catch(() => null);
    if (!loaded) {
      $('blocks').textContent = 'The blocks did not load. Examine your network connection. Then load the page again. You can also use the full form below to edit all settings.';
      return;
    }
    $('blocks').textContent = '';
    blocks = loaded.blockEditor($('blocks'), (p) => { ctx.edited(p); }, blockSettings);
    new ResizeObserver(() => blocks!.resize()).observe($('blocks')); // the blocks share the pane with their settings
    blocks.step(stepNo);
    blocks.show(ctx.project());
    showProblems();
  }

  for (const b of document.querySelectorAll<HTMLButtonElement>('#steps button')) b.onclick = () => setStep(+b.dataset.step!);
  $('step-back').onclick = () => setStep(stepNo - 1, true);
  $('step-next').onclick = () => {
    if (stepNo < 4) return setStep(stepNo + 1, true);
    ctx.toRun();
  };
  ($('advanced') as HTMLDetailsElement).ontoggle = () => renderForm();

  return {
    setStep,
    /** The Project was replaced or changed outside the blocks: show it in them and the form. */
    show(p: Project) { renderForm(); blocks?.show(p); },
    renderForm,
    /** Schema errors and refusals; the full form marks the errors at their fields. */
    setProblems(next: Blocker[]) {
      problems = next;
      showErrors(next.filter((p) => !p.rule));
      showProblems();
    },
    loadBlocks,
  };
}
