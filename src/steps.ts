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

const STEPS = [
  { name: 'Payload Manager', lead: 'Start from an Example under Run, or start a new Project. Put a Payload Manager in the Project block, and set its MAVLink identity and clock. A catalogue is added only when a feature needs one.' },
  { name: 'Payloads and Functions', lead: 'Inside a Payload Manager, add its Payloads; inside a Payload, its Functions with their type, pattern and flags. Give a Function its Device to script how it answers.' },
  { name: 'Clients and Connector', lead: 'Add the Clients that operate the payloads. The Connector block sets the link speed; its settings hold a Router, the vehicle’s landed state and operator control.' },
  { name: 'Run and watch', lead: 'Choose a Scenario under Run and press Play: the messages appear under Messages on the Connector. Script your own Scenarios here, if you like; yours come first under Run.' },
];
const NOUNS: Record<string, string> = { project: 'Project', manager: 'Payload Manager', function: 'Function', function_device: 'Device', device: 'Device', client: 'Client', connector: 'Connector and vehicle', scenario: 'Scenario' };

/** A reason the Project cannot run; a refusal carries the rule that forbids it. */
export type Blocker = Problem & { rule?: Rule };

type Blocks = { show(p: Project): void; step(n: number): void; mark(p: Problem[]): Problem[]; loose(): string[] };

export interface StepsContext {
  project(): Project;
  /** The blocks changed the Project. */
  edited(p: Project): void;
  /** The full form changed the Project in place. */
  formEdited(): void;
  /** Opens a refusal's rule in the detail area. */
  showRule(key: string, title: string, rule: Rule): void;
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
    $('step-lead').textContent = STEPS[n - 1].lead;
    $('step-start').hidden = n !== 1;
    $('step-back').hidden = n === 1;
    $('step-next').textContent = n < 4 ? `Next: ${STEPS[n].name}` : 'Go to Play';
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
      b.querySelector('.chip')!.textContent = count ? `${count} to fix` : '';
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
    if (loose) list.push(el('li', { className: 'loose', textContent: `${loose === 1 ? 'One block is' : `${loose} blocks are`} not connected, so the run leaves ${loose === 1 ? 'it' : 'them'} out. ${[...new Set(homes)].join(' ')}` }));
    $('cannot-run-title').textContent = problems.length ? 'Cannot run yet' : 'To fix';
    $('step-problems').replaceChildren(...list);
    $('cannot-run').hidden = !list.length;
  }

  /** A block's settings: the keys of its schema it does not show itself. */
  function blockSettings(s: Selection | null) {
    const host = $('block-settings');
    const say = (text: string) => host.replaceChildren(el('p', { className: 'muted small', textContent: text }));
    if (!s) return say('Select a block to edit its settings here.');
    const only = s.schema;
    if (!only) return say('Everything about this block is on the block.');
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
      $('blocks').textContent = 'The blocks could not be loaded. Check your connection and reload the page; the full form below still edits everything.';
      return;
    }
    $('blocks').textContent = '';
    blocks = loaded.blockEditor($('blocks'), (p) => { ctx.edited(p); }, blockSettings);
    blocks.step(stepNo);
    blocks.show(ctx.project());
    showProblems();
  }

  for (const b of document.querySelectorAll<HTMLButtonElement>('#steps button')) b.onclick = () => setStep(+b.dataset.step!);
  $('step-back').onclick = () => setStep(stepNo - 1, true);
  $('step-next').onclick = () => {
    if (stepNo < 4) return setStep(stepNo + 1, true);
    $('play').scrollIntoView({ block: 'center' });
    $('play').focus({ focusVisible: true } as FocusOptions); // a ring, though the visitor clicked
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
