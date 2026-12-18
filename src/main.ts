import { manifest } from './release.ts';
const { commit, pins, version } = manifest;
import { version as SIMULATOR_VERSION } from '../package.json';

declare const __COMMIT__: string;
import { check } from './checkpoints.ts';
import { componentKey } from './codec.ts';
import { type LogEntry, type Result, landedStateAt, routerOf, run } from './engine.ts';
import { mavlinkReady } from './mavlink.ts';
import type { ManagerBelief } from './client.ts';
import type { ClientAction, ConnectorFault, Presets, Project, Scenario } from './project.ts';
import { ROUTER } from './router.ts';
import presets from '../presets.json';
import { DEFAULT_BPS } from './engine.ts';
import { MESSAGES, PM, type Rule } from './rules.ts';
import { CATALOGUE_RULES, catalogueDocument, catalogueReasons } from './catalogue.ts';
import { defined, eventsMetadata, unpackArgs } from './events.ts';
import { describe } from './ftp.ts';
import { projectForm } from './editor.ts';
import type { Selection } from './block-editor.ts';
import { profileKey } from './profiles.ts';
import { type Row, row, rowText } from './view.ts';
import { AIRCRAFT, requirementsMarkdown } from './validation.ts';
import { ordered } from './example-order.ts';
import { exportProject, parseProject, readFragment, schemaErrors, shareFragment } from './project-io.ts';
import schema from '../project.schema.json';

const $ = (id: string) => document.getElementById(id)!;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (string | Node)[]) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};
const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag: string, attrs: Record<string, string | number>, text?: string) => {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text) e.textContent = text;
  return e;
};

// shortcut: the vendored package is a local rehearsal build; drop "rehearsal" when a published release is vendored.
$('release').textContent =
  `MAVLink-M ${version}: a rehearsal build of dialect commit ${commit.slice(0, 7)}, not an official release. ` +
  `Upstream definitions pinned at mavlink ${pins.mavlink.slice(0, 7)}, generator pymavlink ${pins.pymavlink.slice(0, 7)}. ` +
  `The manifest digest every frame carries is a stand-in for this build, not a released one. Simulator ${SIMULATOR_VERSION}, commit ${__COMMIT__}.`;

// Examples and built-in Scenarios are data files, listed at build time.
const byName = <T>(files: Record<string, { default: T }>) =>
  new Map(Object.entries(files).map(([path, m]) => [path.split('/').pop()!.slice(0, -5), m.default]));
const examples = ordered(byName(import.meta.glob<{ default: Project }>('../examples/*.json', { eager: true })));
// Each built-in Scenario keeps its file name as `key`, its stable address (#example=…&scenario=…).
const scenarios = [...byName(import.meta.glob<{ default: Scenario & { example: string } }>('../scenarios/*.json', { eager: true }))].map(([key, s]) => ({ ...s, key }));
/** A Scenario the address asks for, chosen once its Example is open. */
let linkedScenario: string | undefined;
const FREE_RUN: Scenario = { name: 'Free run (30 s)', untilMs: 30000 };

// On a phone the Connector, vehicle and fault controls start folded, so the messages come first.
const phone = matchMedia('(max-width: 47.99rem)');
($('more') as HTMLDetailsElement).open = !phone.matches;
phone.onchange = () => { if (!phone.matches) ($('more') as HTMLDetailsElement).open = true; }; // wider screens hide the fold's summary

const exampleSelect = $('example') as HTMLSelectElement;
const scenarioSelect = $('scenario') as HTMLSelectElement;
const speedSelect = $('speed') as HTMLSelectElement;
const linkSelect = $('link') as HTMLSelectElement;
const landedSelect = $('landed') as HTMLSelectElement;
exampleSelect.append(el('option', { value: '', textContent: 'None: your own Project' }));
for (const [key, p] of examples) exampleSelect.append(el('option', { value: key, textContent: p.name }));

let project: Project;
let showErrors: ReturnType<typeof projectForm>['showErrors'] = () => [];
let scenario: Scenario;
let result: Result;
let checks: ReturnType<typeof check> = [];
let playhead = 0; // virtual ms
let selected = -1;
let playing = false;
/** An item other than a message shown in the detail area; `live` ones are rebuilt as the run plays. */
let pinned: { key: string; live?: boolean; build: () => (string | Node)[] } | null = null;
let shownDetail = ''; // the key of what the detail area holds, so it is rebuilt only when that changes
/** MAVLink FTP transfers shown frame by frame; the others are one collapsed row each. */
const expanded = new Set<number>();

const STORE = 'payload-connector-sim:project';

/** Opens a Project in the editor and the simulator. */
function open(p: Project) {
  project = p;
  refresh();
}

/** The Project changed other than through the blocks: show it in them and the form, and replay it. */
function refresh() {
  renderForm();
  blocks?.show(project);
  load();
}

// The editor: four steps along one path, each editing its part of the Project with blocks. The
// full form is an advanced view, folded, and rendered only while it is open.
const STEPS = [
  { name: 'Payload Manager', lead: 'Start from an Example under Run, or start a new Project. Put a Payload Manager in the Project block, and set its MAVLink identity and clock. A catalogue is added only when a feature needs one.' },
  { name: 'Payloads and Functions', lead: 'Inside a Payload Manager, add its Payloads; inside a Payload, its Functions with their type, pattern and flags. Give a Function its Device to script how it answers.' },
  { name: 'Clients and Connector', lead: 'Add the Clients that operate the payloads. The Connector block sets the link speed; its settings hold a Router, the vehicle\u2019s landed state and operator control.' },
  { name: 'Run and watch', lead: 'Choose a Scenario under Run and press Play: the messages appear under Messages on the Connector. Script your own Scenarios here, if you like; yours come first under Run.' },
];
let stepNo = 1;
let problems: { path: string; message: string }[] = [];
/** The step whose blocks hold the object at a JSON Pointer. */
const stepOf = (path: string) =>
  /^\/(payloadManagers\/\d+\/payloads|deviceBehaviours)/.test(path) ? 2 : /^\/(clients|connector|router|landedState|operatorControl)/.test(path) ? 3 : /^\/scenarios/.test(path) ? 4 : 1;
const NOUNS: Record<string, string> = { project: 'Project', manager: 'Payload Manager', function: 'Function', function_device: 'Device', device: 'Device', client: 'Client', connector: 'Connector and vehicle', scenario: 'Scenario' };

function setStep(n: number) {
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
}

/** Each problem on its block; the ones in another step listed with a way there, and counted on that step. */
function showProblems() {
  const off = blocks ? blocks.mark(problems) : problems;
  for (const b of document.querySelectorAll<HTMLButtonElement>('#steps button')) {
    const count = problems.filter((p) => stepOf(p.path) === +b.dataset.step!).length;
    b.querySelector('.chip')!.textContent = count ? `${count} to fix` : '';
  }
  $('step-problems').replaceChildren(...off.map((p) => {
    const n = stepOf(p.path);
    const go = el('button', { type: 'button', className: 'item' }, el('span', { className: 'label', textContent: `${p.path || 'Project'}: ${p.message}` }), el('span', { className: 'chip bad', textContent: n === stepNo ? 'Here' : `Step ${n}` }));
    go.onclick = () => setStep(n);
    return el('li', {}, go);
  }));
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

// Blocks: loaded on first use, so that Blockly stays out of the main bundle; the page asks for them at once.
let blocks: { show(p: Project): void; step(n: number): void; mark(p: { path: string; message: string }[]): { path: string; message: string }[] } | undefined;
async function loadBlocks() {
  const loaded = await import('./block-editor.ts').catch(() => null);
  if (!loaded) {
    $('blocks').textContent = 'The blocks could not be loaded. Check your connection and reload the page; the full form below still edits everything.';
    return;
  }
  $('blocks').textContent = '';
  blocks = loaded.blockEditor($('blocks'), (p) => { project = p; renderForm(); load(); }, blockSettings);
  blocks.step(stepNo);
  blocks.show(project);
  showProblems();
}

/** Renders the full form for the Project, while it is open; adding or removing items renders it again. */
let formTimer = 0;
function renderForm() {
  if (!($('advanced') as HTMLDetailsElement).open) return void (showErrors = () => []);
  const f = projectForm(schema, project as any, (structural) => {
    if (structural) renderForm();
    load();
    clearTimeout(formTimer);
    formTimer = window.setTimeout(() => blocks?.show(project), 300); // the blocks show what the form wrote
  });
  showErrors = f.showErrors;
  $('editor').replaceChildren(f.form);
}

/** After every change: keep the Project, check it, and replay it. */
function load() {
  localStorage.setItem(STORE, JSON.stringify(project));
  const json = JSON.stringify(project);
  const example = [...examples].find(([, p]) => JSON.stringify(p) === json)?.[0] ?? '';
  exampleSelect.value = example;
  const errors = schemaErrors(project);
  showErrors(errors);
  problems = errors;
  showProblems();
  if (errors.length) {
    setPlaying(false);
    return $('requirements').replaceChildren(el('p', { textContent: 'The Project is incomplete or does not match the Project schema. Each problem is marked on its block, and counted on its step above.' }));
  }
  // A feature that needs a catalogue adds one to the Project itself, so that it is kept, exported and editable.
  const needing = project.payloadManagers.filter((m) => !m.catalogue && catalogueReasons(m).length);
  for (const m of needing) m.catalogue = catalogueDocument(m, m.payloads, 1);
  if (needing.length) return refresh();
  // The specification's built-in Scenarios replay an Example as shipped; an edited Project runs freely.
  // The Project's own Scenarios come first; the one running stays chosen while the Project is edited.
  const options = [...(project.scenarios ?? []), ...scenarios.filter((s) => s.example === example), FREE_RUN];
  scenarioSelect.replaceChildren(...options.map((s, i) => el('option', { value: String(i), textContent: s.name })));
  scenarioSelect.onchange = () => start(options[+scenarioSelect.value]);
  const linked = options.findIndex((s) => 'key' in s && s.key === linkedScenario);
  linkedScenario = undefined;
  const kept = linked >= 0 ? linked : Math.max(0, options.findIndex((s) => s.name === scenario?.name));
  scenarioSelect.value = String(kept);
  start(options[kept]);
  // An Example and its built-in Scenario have a stable address to cite; an edited Project has none.
  const s = options[kept];
  history.replaceState(null, '', location.pathname + location.search + (example ? `#example=${example}${'key' in s ? `&scenario=${s.key}` : ''}` : ''));
}

function start(s: Scenario, at = 0) {
  scenario = s;
  try {
    result = run(project, scenario);
  } catch (e) {
    setPlaying(false);
    return $('requirements').replaceChildren(el('p', { textContent: `The simulator failed on this Project: ${e}` }));
  }
  checks = check(result, scenario.checkpoints);
  problems = result.refusals.filter((r) => r.at !== undefined).map((r) => ({ path: r.at!, message: r.text }));
  showProblems();
  showRouter();
  playhead = at;
  selected = visible() - 1;
  pinned = null;
  shownDetail = '';
  setPlaying(false);
  renderRequirements();
  render();
}

/** The rule behind a message or requirement, with the simulator's reading where it has one. */
const ruleBlock = (r: Rule) => [
  el('p', {}, r.text, ' ', el('a', { href: r.href, textContent: 'Read the rule' })),
  ...(r.reading ? [el('p', { className: 'reading' }, el('strong', { textContent: 'Simulator’s reading. ' }), r.reading)] : []),
];

/** On one column the detail area sits above the panels whose items open in it: bring it into view. */
const reveal = () => { if (!matchMedia('(min-width: 64rem)').matches) $('detail').scrollIntoView({ block: 'nearest' }); };

/** A one-line item that opens its detail in the detail area. */
function item(key: string, label: (string | Node)[], build: () => (string | Node)[], live = false) {
  const b = el('button', { type: 'button', className: 'item' }, el('span', { className: 'label' }, ...label));
  b.dataset.key = key;
  b.onclick = () => { pinned = { key, live, build }; render(); reveal(); };
  return el('li', {}, b);
}

/** The refusals of an invalid Project, or what each Payload Manager must implement: a summary per manager that expands to its items. */
function renderRequirements() {
  const ruleItem = (key: string, text: string, r: Rule) =>
    item(key, [text, ...(r.reading ? [' ', el('span', { className: 'chip warn', textContent: 'reading' })] : [])], () => [el('h3', { textContent: text }), ...ruleBlock(r)]);
  if (result.refusals.length) {
    return $('requirements').replaceChildren(
      el('p', { className: 'alert', textContent: 'This configuration is refused before simulation, because the specification forbids it. Select a refusal to read its rule.' }),
      el('ul', { className: 'items', id: 'refusals' }, ...result.refusals.map((r, i) => ruleItem(`refusal ${i}`, r.text, r.rule))),
    );
  }
  const aircraft = result.requirements.filter((r) => r.manager === AIRCRAFT);
  $('requirements').replaceChildren(el('p', { className: 'small muted', textContent: 'The Payload Manager is on the payload side of the Connector, as the parent connector specification requires: demating the payload takes it and its link down.' }), ...Object.entries(result.tiers).map(([id, tier]) => {
    const own = result.requirements.filter((r) => r.manager === id);
    const groups = [...new Set(own.map((r) => r.group))];
    const catalogue = result.catalogues[id];
    return el('details', { className: 'manager' },
      el('summary', {}, el('h3', { textContent: result.parties.find((p) => p.id === id)?.name ?? id }), ' ', (tier === 'Runtime-only Payload Manager' ? el('a', { className: 'chip tier', href: 'docs/notes/runtime-only-payload-manager.html', title: 'The simulator’s reading: the dialect defines no such tier', textContent: `${tier} (reading)` }) : el('span', { className: 'chip tier', textContent: tier })), ' ', el('span', { className: 'muted small', textContent: `${own.length} requirements` })),
      // Only a Catalogue Payload Manager offers its catalogue; why it is needed, and its export, open in the detail area.
      ...(catalogue ? [el('ul', { className: 'items' }, item(`catalogue ${id}`, [`Catalogue: ${catalogue.bytes} bytes`], () => [
        el('h3', { textContent: `Catalogue: ${catalogue.bytes} bytes` }),
        ...(catalogue.reasons.length ? [el('p', {}, 'Added because ', catalogue.reasons.join(' ')), ...ruleBlock(CATALOGUE_RULES.needed)] : []),
        el('div', { className: 'actions' }, el('button', { type: 'button', textContent: 'Export catalogue', onclick: () => exportCatalogue(id, catalogue.json) })),
      ]))] : []),
      ...groups.flatMap((g) => [el('h4', { className: 'small muted', textContent: g }),
        el('ul', { className: 'items' }, ...own.filter((r) => r.group === g).map((r) => ruleItem(`requirement ${own.indexOf(r)} ${id}`, r.text, r.rule)))]),
    );
  }), el('details', { className: 'manager' }, el('summary', {}, el('h3', { textContent: 'Aircraft side' }), ' ', el('span', { className: 'muted small', textContent: `${aircraft.length} requirements` })),
    el('ul', { className: 'items' }, ...aircraft.map((r, i) => ruleItem(`requirement ${i} ${AIRCRAFT}`, r.text, r.rule)))),
  el('div', { className: 'actions' }, el('button', { type: 'button', textContent: 'Export requirements (Markdown)', onclick: () => download(`${project.name}-requirements.md`, requirementsMarkdown(project, result), 'text/markdown') })));
}

function download(name: string, text: string, type: string) {
  el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }).click();
}

/** Downloads a manager's catalogue as published at startup: valid against the dialect's catalogue schema. */
function exportCatalogue(id: string, json: string) {
  const a = el('a', { href: URL.createObjectURL(new Blob([json], { type: 'application/json' })), download: `${id}-payloads.json` });
  a.click();
  URL.revokeObjectURL(a.href);
}

/** The visitor acts as a Client's operator, or changes the link speed or landed state: the run is replayed with that change at the playhead. */
type Untimed<T> = T extends unknown ? Omit<T, 'atMs'> : never;
function operate(action: Untimed<ClientAction> | { bitsPerSecond: number } | { landedState: string }) {
  const atMs = Math.round(playhead);
  const wasPlaying = playing;
  const keep = pinned;
  start({
    ...scenario,
    name: `${scenario.name.replace(/ \(your requests\)$/, '')} (your requests)`,
    untilMs: Math.max(scenario.untilMs, atMs + 15000),
    ...('bitsPerSecond' in action
      ? { linkSpeeds: [...(scenario.linkSpeeds ?? []), { atMs, bitsPerSecond: action.bitsPerSecond }] }
      : 'landedState' in action
      ? { landedStates: [...(scenario.landedStates ?? []), { atMs, landedState: action.landedState }] }
      : { actions: [...(scenario.actions ?? []), { atMs, ...action } as ClientAction] }),
    checkpoints: [], // the specification's checkpoints no longer describe this run
  }, atMs);
  replayed(keep, wasPlaying);
}

/** The visitor applies a Connector Fault at the playhead: the run is replayed with it added. */
function inject(fault: Record<string, unknown>) {
  const atMs = Math.round(playhead);
  const wasPlaying = playing;
  const keep = pinned;
  start({
    ...scenario,
    name: `${scenario.name.replace(/ \(your requests\)$/, '')} (your requests)`,
    untilMs: Math.max(scenario.untilMs, atMs + 15000),
    faults: [...(scenario.faults ?? []), { atMs, ...fault } as ConnectorFault],
    checkpoints: [],
  }, atMs);
  replayed(keep, wasPlaying);
}

/** After a replay from the playhead, the detail area keeps what the visitor had open. */
function replayed(keep: typeof pinned, wasPlaying: boolean) {
  pinned = keep;
  render();
  setPlaying(wasPlaying);
}

const FAULTS: [string, (manager: string, payloadId: number) => Record<string, unknown>][] = [
  ['Drop the next message to the Client', () => ({ fault: 'drop', direction: 'downlink' })],
  ['Drop the next message to the Payload Manager', () => ({ fault: 'drop', direction: 'uplink' })],
  ['Delay the next message to the Client by 1 s', () => ({ fault: 'delay', direction: 'downlink', delayMs: 1000 })],
  ['Duplicate the next message to the Payload Manager', () => ({ fault: 'duplicate', direction: 'uplink' })],
  ['Take the downlink down', () => ({ fault: 'link-down', direction: 'downlink' })],
  ['Take the uplink down', () => ({ fault: 'link-down', direction: 'uplink' })],
  ['Bring both directions up', () => ({ fault: 'link-up', direction: 'both' })],
  ['Restart the Payload Manager', (manager) => ({ fault: 'restart', manager })],
  ['Replace the payload behind the manager', (manager, payloadId) => ({ fault: 'hot-swap', manager, payloadId })],
  ['Demate the payload and its Payload Manager', (manager) => ({ fault: 'demate', manager })],
  ['Mate the payload and its Payload Manager', (manager) => ({ fault: 'mate', manager })],
];
const faultSelect = $('fault') as HTMLSelectElement;
faultSelect.replaceChildren(...FAULTS.map(([label], i) => el('option', { value: String(i), textContent: label })));
$('apply-fault').onclick = () => {
  // A payload-side event is of the Payload Manager in the selected message, else of the first one.
  const e = result?.log[selected];
  const m = project.payloadManagers.find((pm) => e && [e.from, ...e.to].some((id) => id === pm.id || id === `${pm.id}-device`)) ?? project.payloadManagers[0];
  inject(FAULTS[+faultSelect.value][1](m.id, m.payloads[0].payloadId));
};

// Router presets are data (presets.json): picking one writes its Router settings into the Project.
const ROUTERS = (presets as Presets).routers;
const routerSelect = $('router') as HTMLSelectElement;
/** The preset the run's Router was taken from, while its settings are still that preset's. */
const routerPreset = () => {
  const r = routerOf(project, scenario);
  return ROUTERS.find((p) => p.id === r?.preset && p.router.behaviour === r.behaviour);
};
routerSelect.onchange = () => {
  const preset = ROUTERS.find((p) => p.id === routerSelect.value);
  if (preset) project.router = { ...preset.router, preset: preset.id };
  else delete project.router;
  refresh();
};
/** Shows the run's Router: none, a preset, or settings that are no preset's. */
function showRouter() {
  const r = routerOf(project, scenario);
  const preset = routerPreset();
  routerSelect.replaceChildren(
    el('option', { value: '', textContent: 'None' }),
    ...ROUTERS.map((p) => el('option', { value: p.id, textContent: p.name })),
    ...(r && !preset ? [el('option', { value: 'custom', textContent: `Custom: ${r.behaviour.replace(/-/g, ' ')}` })] : []),
  );
  routerSelect.value = preset?.id ?? (r ? 'custom' : '');
}
/** The id of the Payload Manager a Client knows by `system/component`, for an operator's action. */
const managerId = (key: string) => project.payloadManagers.find((m) => componentKey(m.systemId, m.componentId) === key)?.id;

/** The link speed at the playhead. */
const linkAt = (ms: number) =>
  (scenario.linkSpeeds ?? []).filter((l) => l.atMs <= ms).sort((a, b) => a.atMs - b.atMs).at(-1)?.bitsPerSecond
  ?? project.connector.bitsPerSecond ?? DEFAULT_BPS;

const visible = () => result.log.filter((e) => e.receivedMs <= playhead).length;

function step() {
  const next = result.log[visible()];
  if (!next) return setPlaying(false);
  playhead = next.receivedMs;
  selected = visible() - 1;
  render();
}

function setPlaying(on: boolean) {
  playing = on && !!result && playhead < result.endMs;
  $('play').textContent = playing ? 'Pause' : 'Play';
  if (!playing) return;
  let last = performance.now();
  const tick = (t: number) => {
    if (!playing) return;
    const before = visible();
    playhead = Math.min(result.endMs, playhead + (t - last) * +speedSelect.value);
    last = t;
    if (visible() !== before) selected = visible() - 1;
    render();
    if (playhead >= result.endMs) setPlaying(false);
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

const secs = (ms: number) => `${(ms / 1000).toFixed(3)} s`;
const openParts = new Set<string>(); // the detail area's collapsed parts the visitor has opened
const part = (title: string, ...body: Node[]) => {
  const d = el('details', { open: openParts.has(title) }, el('summary', { textContent: title }), ...body);
  d.ontoggle = () => (d.open ? openParts.add(title) : openParts.delete(title));
  return d;
};

/** The detail area for a message: everything a diagram row leaves out. */
function messageDetail(e: LogEntry) {
  const table = el('table', {}, el('tr', {}, el('th', { textContent: 'Field' }), el('th', { textContent: 'Value' })));
  for (const [k, v] of Object.entries(e.fields)) table.append(el('tr', {}, el('td', {}, el('code', { textContent: k })), el('td', {}, el('code', { textContent: String(v) }))));
  const r = row(e);
  return [
    el('h3', { textContent: rowText(r) }),
    el('dl', { className: 'facts' },
      el('dt', { textContent: 'From' }), el('dd', { textContent: e.from }),
      ...(e.to.length ? [el('dt', { textContent: 'To' }), el('dd', { textContent: e.to.join(', ') })] : []),
      el('dt', { textContent: 'Sent' }), el('dd', { textContent: secs(e.sentMs) }),
      ...(e.lost ? [el('dt', { textContent: e.from === ROUTER ? 'Not forwarded' : 'Lost' }), el('dd', { className: 'attention', textContent: e.lost })]
        : [el('dt', { textContent: 'Received' }), el('dd', { textContent: secs(e.receivedMs) })]),
    ),
    ...ruleBlock(e.rule),
    // How a firmware preset's behaviour is known, beside each message its Router forwards or drops.
    ...(e.from === ROUTER && routerPreset() ? [el('p', { className: 'reading' }, el('strong', { textContent: `${routerPreset()!.name}. ` }), routerPreset()!.provenance)] : []),
    el('h4', { textContent: 'Decoded fields' }), table,
    ...eventArguments(e),
    e.frame.length
      ? part(`Frame bytes (${e.frame.length}, MAVLink 2, unsigned)`, el('pre', { textContent: e.frame.map((b) => b.toString(16).padStart(2, '0')).join(' ') }))
      : el('p', { className: 'small muted', textContent: 'No MAVLink frame: this happens off the Connector.' }),
    part('Each Client’s belief after this message', el('pre', { textContent: JSON.stringify(e.beliefs, null, 2) })),
  ];
}

/** An EVENT's arguments, named and typed as its sender's events metadata defines them. */
function eventArguments(e: LogEntry): Node[] {
  const m = e.name === 'EVENT' && project.payloadManagers.find((d) => d.id === e.from);
  const def = m && defined(eventsMetadata(m.componentId, m.payloads), e.fields.id as number);
  if (!def) return [];
  const bytes = String(e.fields.arguments).match(/../g)!.map((h) => parseInt(h, 16));
  const values = unpackArgs(def.arguments, bytes);
  return [el('h4', { textContent: `Arguments of ${def.name}, as the events metadata defines them` }), el('table', {},
    el('tr', {}, el('th', { textContent: 'Argument' }), el('th', { textContent: 'Value' })),
    ...def.arguments.map((a) => el('tr', {}, el('td', {}, el('code', { textContent: `${a.type} ${a.name}` })), el('td', {}, el('code', { textContent: String(values[a.name]) })))))];
}

/** Before any message is selected: what this run shows and what to do first. */
const firstDetail = () => [
  el('h3', { textContent: scenario.name }),
  ...(scenario.description ? [el('p', { className: 'small', textContent: scenario.description })] : []),
  ...(scenario.rule ? [el('p', { className: 'small' }, el('a', { href: scenario.rule, textContent: 'Read the specification sequence' }))] : []),
  el('p', { className: 'small muted', textContent: 'Press Play or Step to send the first message, then select any message, Function or requirement to see its detail here.' }),
];

function render() {
  linkSelect.value = String(linkAt(playhead));
  $('time').textContent = `${(playhead / 1000).toFixed(3)} / ${(result.endMs / 1000).toFixed(1)} s`;
  landedSelect.value = landedStateAt(project, scenario, playhead) ?? 'MAV_LANDED_STATE_UNDEFINED';
  const shown = result.log.slice(0, visible());
  renderDiagram(shown);

  // Checkpoints, marked met once the playhead has passed the message that met them.
  let met = 0;
  $('checkpoints').replaceChildren(...checks.map((c) => {
    const passed = c.met && c.at! < shown.length;
    if (passed) met++;
    return el('li', { className: passed ? 'met' : c.met ? 'pending' : 'missed' }, `${passed ? '✓ ' : c.met ? '… ' : '✗ '}${c.label}`);
  }));
  $('checkpoints-count').textContent = `${met} of ${checks.length} met`;
  $('checkpoints-count').className = `chip${met === checks.length ? ' good' : checks.some((c) => !c.met) ? ' bad' : ''}`;
  $('checkpoints-section').hidden = !checks.length;

  renderBeliefs(shown.at(-1)?.beliefs ?? {});

  // The detail area holds one thing: the pinned item, else the selected message, else how to start.
  const e = shown[selected];
  const key = pinned ? pinned.key : e ? `message ${selected}` : 'first';
  if (key !== shownDetail || pinned?.live) $('detail').replaceChildren(...(pinned ? pinned.build() : e ? messageDetail(e) : firstDetail()));
  shownDetail = key;
  for (const b of document.querySelectorAll<HTMLElement>('.item')) b.classList.toggle('selected', b.dataset.key === pinned?.key);
}

const measure = document.createElement('canvas').getContext('2d')!;
measure.font = 'bold 13px system-ui, sans-serif'; // bold: an upper bound for the row labels and the party names
const textWidth = (text: string) => measure.measureText(text).width;

/** Sequence diagram: one column per party, one row per message, in order of receipt. */
function renderDiagram(shown: LogEntry[]) {
  if (!shown.length) return $('diagram').replaceChildren(el('p', { className: 'empty', textContent: 'No message yet. Press Play, or Step to send one message at a time.' }));
  // A collapsed MAVLink FTP transfer is one row, at its first frame, counting the frames received so far.
  const first = (e: LogEntry, i: number) => e.transfer !== undefined && shown.findIndex((x) => x.transfer === e.transfer) === i;
  const lines = shown.flatMap((e, i) => (e.transfer === undefined || expanded.has(e.transfer) || first(e, i) ? [{ e, i }] : []));
  const rows = lines.map(({ e, i }): Row => {
    if (!first(e, i)) return row(e);
    if (expanded.has(e.transfer!)) return { ...row(e), name: `▾ ${row(e).name}` };
    const frames = shown.filter((x) => x.transfer === e.transfer);
    const { path, bytes, bitsPerSecond, startMs } = result.transfers[e.transfer!];
    return { name: `▸ MAVLink FTP ${path}`, cue: `${bytes} bytes, ${frames.filter((x) => x.from !== ROUTER).length} frames, ${((frames.at(-1)!.receivedMs - startMs) / 1000).toFixed(2)} s at ${bitsPerSecond} bit/s` };
  });
  // Columns fit the longest label; the box scrolls sideways when the parties do not fit.
  const COL = Math.max(150, ...rows.map((r) => textWidth(rowText(r)) + 16)), ROW = 30, TOP = 6, LEFT = 48;
  const EDGE = 56; // room for a party's name beside the outer columns
  const x = new Map(result.parties.map((p, i) => [p.id, LEFT + EDGE + i * COL]));
  const height = TOP + lines.length * ROW + 10;
  const width = LEFT + 2 * EDGE + COL * (result.parties.length - 1);
  const fit = (cx: number, text: string) => Math.min(Math.max(cx, LEFT + textWidth(text) / 2), width - textWidth(text) / 2); // keep centred text inside
  // The party names stay in view as the rows scroll.
  const head = svg('svg', { width, height: 28, class: 'parties', 'aria-hidden': 'true' });
  const diagram = svg('svg', { width, height, role: 'list', 'aria-label': 'Messages, in order of receipt' });
  for (const p of result.parties) {
    const name = p.name === p.role ? p.name : `${p.name} (${p.role})`;
    head.append(svg('text', { x: fit(x.get(p.id)!, name), y: 19, 'text-anchor': 'middle', 'font-weight': 'bold' }, name));
    diagram.append(svg('line', { x1: x.get(p.id)!, y1: 0, x2: x.get(p.id)!, y2: height, stroke: '#94a3b8', 'stroke-dasharray': '4 4' }));
  }
  const middle = LEFT + EDGE + (COL * (result.parties.length - 1)) / 2;
  lines.forEach(({ e, i }, n) => {
    const y = TOP + n * ROW + ROW / 2;
    const r = rows[n];
    const group = first(e, i) ? e.transfer! : undefined;
    const isSelected = !pinned && (i === selected || (group !== undefined && !expanded.has(group) && shown[selected]?.transfer === group));
    // A fault with no single party is a note across the diagram; one that has a party is a note over its column.
    const isNote = !e.to.length;
    const [x1, x2] = isNote ? [x.get(e.from) ?? middle, x.get(e.from) ?? middle] : [x.get(e.from)!, x.get(e.to[0])!];
    const g = svg('g', { role: 'listitem', tabindex: 0, ...(group !== undefined && { 'aria-expanded': String(expanded.has(group)) }), class: `row${isSelected ? ' selected' : ''}${e.lost ? ' lost' : ''}${r.bad ? ' bad' : ''}${isNote ? ' note' : ''}`,
      'aria-label': `${secs(e.receivedMs)}, ${e.from}${isNote ? '' : ` to ${e.to.join(', ')}`}: ${rowText(r)}` });
    const label = svg('text', { x: fit((x1 + x2) / 2, rowText(r)), y: y + 1, 'text-anchor': 'middle' }, r.name);
    if (r.cue) label.append(svg('tspan', { class: 'cue' }, ` · ${r.cue}`));
    g.append(
      svg('rect', { x: 0, y: y - ROW / 2, width: '100%', height: ROW, class: 'hit' }),
      svg('text', { x: 4, y: y + 4, class: 'time' }, (e.receivedMs / 1000).toFixed(3)),
      ...(isNote ? [] : [svg('line', {
        x1, y1: y + 6, x2: e.lost ? (x1 + x2) / 2 : x2 + (x2 > x1 ? -6 : 6), y2: y + 6, stroke: 'currentColor',
        ...(e.frame.length ? {} : { 'stroke-dasharray': '2 3' }), // no frame: the Device interface
        ...(e.lost ? {} : { 'marker-end': 'url(#arrow)' }),
      })]),
      label,
      // The arrow points at the first receiver; every other party on the shared Connector receives the frame too.
      ...(e.lost ? [] : e.to.slice(1)).map((id) => svg('circle', { cx: x.get(id)!, cy: y + 6, r: 3.5, class: 'heard' })),
    );
    const choose = () => {
      if (group !== undefined) expanded.has(group) ? expanded.delete(group) : expanded.add(group);
      selected = i;
      pinned = null;
      render();
    };
    g.addEventListener('click', choose);
    g.addEventListener('keydown', (k) => { if ((k as KeyboardEvent).key === 'Enter' || (k as KeyboardEvent).key === ' ') { k.preventDefault(); choose(); } });
    diagram.append(g);
  });
  const defs = svg('defs', {});
  const marker = svg('marker', { id: 'arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 8, markerHeight: 8, orient: 'auto-start-reverse' });
  marker.append(svg('path', { d: 'M0,0 L10,5 L0,10 z', fill: 'currentColor' }));
  defs.append(marker);
  diagram.prepend(defs);
  const box = $('diagram');
  const focused = box.contains(document.activeElement) ? [...box.querySelectorAll('.row')].indexOf(document.activeElement as Element) : -1;
  const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - ROW;
  box.replaceChildren(head, diagram);
  if (focused >= 0) (diagram.querySelectorAll('.row')[focused] as SVGGElement | undefined)?.focus({ preventScroll: true });
  if (atEnd) box.scrollTop = box.scrollHeight; // follow the newest message unless the visitor scrolled back
}

// What each Client believes about each Function, beside the requests it can make.
const VERBS: Record<string, [string, string]> = {
  ARM: ['PAYLOAD_OPERATION_ARM', 'Arm'], DISARM: ['PAYLOAD_OPERATION_DISARM', 'Disarm'],
  ACTIVATE: ['PAYLOAD_OPERATION_ACTIVATE', 'Activate'], DEACTIVATE: ['PAYLOAD_OPERATION_DEACTIVATE', 'Deactivate'],
  RESET: ['PAYLOAD_OPERATION_RESET', 'Reset'], SELF_TEST: ['PAYLOAD_OPERATION_RUN_SELF_TEST', 'Run self-test'],
};
const FLAGS_RULE = `${MESSAGES}#PAYLOAD_CAPABILITY_FLAGS`;
const MANIFEST_RULE = `${PM}#versions`;
const freshChip = (f: string) => el('span', { className: `chip ${f === 'current' ? 'good' : 'bad'}`, textContent: f });
let beliefsNow: Record<string, any> = {};

/** Each Client: a line per Function with its state and freshness; selecting one opens its full belief and its requests. */
function renderBeliefs(beliefs: Record<string, any>) {
  beliefsNow = beliefs;
  const sections = result.parties.filter((p) => p.role === 'Client').map((c) => {
    const managers = Object.entries(beliefs[c.id] ?? {}) as [string, ManagerBelief][];
    const body: Node[] = [el('h3', { textContent: c.name })];
    if (!managers.some(([, m]) => Object.keys(m.functions).length)) body.push(el('p', { className: 'small muted', textContent: 'No Function discovered yet.' }));
    for (const [key, m] of managers) {
      if (m.noReturnPath) {
        // The Client tells its operator and offers each stop; only the operator's choice sends one.
        body.push(el('div', { className: 'alert small' },
          el('strong', { textContent: `Nothing back from manager ${key} for ${(m.noReturnPath.silentForMs / 1000).toFixed(1)} s. ` }),
          'The simulator shows this after 3 s; the specification sets no time. ',
          m.noReturnPath.offers.length ? 'Last reported not safe; choose whether to stop each:' : 'No Function was last reported not safe.',
          el('br'),
          ...m.noReturnPath.offers.map((o) => {
            const [payloadId, functionId] = o.function.split('/').map(Number);
            return el('button', { type: 'button', textContent: `${o.operation === 'DISARM' ? 'Disarm' : 'Deactivate'} function ${o.function} (instance ${o.instanceEpoch})`, onclick: () => operate({ client: c.id, manager: managerId(key), operation: `PAYLOAD_OPERATION_${o.operation}`, payloadId, functionId }) });
          })));
      }
      // NOT_IN_CONTROL is shown to the operator, who alone chooses whether to request control (GP #operator-control).
      const refused = Object.entries(m.requests).filter(([, r]) => r.result === 'NOT_IN_CONTROL').map(([id]) => id);
      const system = project.clients.find((p) => p.id === c.id)?.systemId;
      if (refused.length && m.control?.gcsMain !== system) {
        body.push(el('div', { className: 'alert small' },
          el('strong', { textContent: `Not in control of manager ${key}: request ${refused.join(', ')} rejected NOT_IN_CONTROL. ` }),
          m.control?.request === 'SENT' ? 'Control requested; waiting for the answer.' : 'Nothing is sent until you choose.', el('br'),
          ...(m.control?.request === 'SENT' ? [] : [el('button', { type: 'button', textContent: 'Request control', onclick: () => operate({ client: c.id, manager: managerId(key), control: 'request' }) })])));
      }
      const list = el('ul', { className: 'items' });
      for (const [fk, f] of Object.entries(m.functions)) {
        const s = f.state as any;
        list.append(item(`function ${c.id} ${key} ${fk}`, [
          el('span', {}, `${f.payloadLabel}: ${f.functionLabel} `),
          el('span', { className: 'chip', textContent: s.freshness === 'missing' ? 'no report' : s.activationState }), ' ',
          ...(s.freshness === 'missing' ? [] : [freshChip(s.freshness), ' ']),
          ...(s.keptInView ? [el('span', { className: 'chip warn', textContent: `kept: ${s.keptInView.activationState}` }), ' '] : []),
          ...(s.attention && s.attention !== 'none' ? [el('span', { className: 'chip bad', textContent: 'needs attention' })] : []),
          ...(s.caution && s.caution !== 'none' ? [el('span', { className: 'chip warn', textContent: 'caution' })] : []),
          // Only every listed record reporting a current CLEAR, under a held lease, is all clear; missing or stale never is.
          ...(f.inhibitions ? [' ', el('span', { className: `chip ${f.inhibitions.allClear ? 'good' : 'warn'}`, textContent: f.inhibitions.allClear ? 'inhibitions clear' : 'inhibitions not clear' })] : []),
        ], () => functionDetail(c.id, c.name, key, fk), true));
      }
      body.push(el('p', { className: 'small muted' }, `Manager ${key} · time basis `,
        el('span', { className: `chip ${m.time === 'no usable basis' ? 'bad' : 'good'}`, textContent: m.time }),
        ...Object.entries(m.pendingEpochs ?? {}).map(([payloadId, epoch]) => el('span', { className: 'chip warn', textContent: `payload ${payloadId}: confirming epoch ${epoch}` })),
        ...(m.manifest === 'unsupported' ? [' ', el('span', { className: 'chip warn', textContent: 'manifest not supported' })] : []),
        ...(m.control ? [' ', el('span', { className: `chip ${m.control.gcsMain === system ? 'good' : 'warn'}`, textContent: m.control.gcsMain === system ? 'in control' : m.control.gcsMain ? `GCS ${m.control.gcsMain} in control` : 'no GCS in control' })] : [])), list);
    }
    return el('section', {}, ...body);
  });
  $('beliefs').replaceChildren(...sections);
}

/** One Function as a Client believes it now, with the requests the visitor can make from that Client. */
function functionDetail(clientId: string, clientName: string, key: string, fk: string): (string | Node)[] {
  const m = beliefsNow[clientId]?.[key] as ManagerBelief | undefined;
  const f = m?.functions[fk];
  if (!m || !f) return [el('p', { className: 'small muted', textContent: `${clientName} does not know this Function at this point of the run.` })];
  const s = f.state as any;
  const [payloadId, functionId] = fk.split('/').map(Number);
  const limited = m.manifest === 'unsupported';
  const facts: [string, string | Node][] = [
    ['Client', clientName], ['Function', `${fk} on manager ${key}`],
    ['State', s.freshness === 'missing' ? 'No report' : s.activationState],
    ...(s.freshness === 'missing' ? [] : [['Report', freshChip(s.freshness)] as [string, Node]]),
    ...(s.availability ? [['Availability', `${s.availability}, ${s.health}`], ['Changed by', `${s.changeSource}${s.changeRequester === 'none' ? '' : ` ${s.changeRequester}`}`]] as [string, string][] : []),
    ...(s.keptInView ? [['Kept in view', `${s.keptInView.activationState}, not current (${s.keptInView.freshness})`]] as [string, string][] : []),
    ['Time basis', m.time === 'no usable basis' ? 'no usable basis: its reports are of unknown age, and only a stop can be stamped' : m.time],
  ];
  // PAYLOAD_RESOURCE is its own observation, with its own freshness; only a current report shows a unit as available.
  const u = f.resource;
  if (u) facts.push(['Units', u.freshness === 'missing' ? 'No report' : el('span', {}, `${u.remaining} of ${u.capacity} left, ${u.resourceState}, replenishment ${u.replenishmentEpoch} `, freshChip(u.freshness),
    u.resourceState === 'AVAILABLE' && !u.available ? ' not known to be available now' : '')]);
  // Each inhibition and measurement, against the catalogue inventory.
  const recordLine = (id: string, r: Record<string, any>, what: string) =>
    el('div', {}, `${id}${r.label ? ` ${r.label}` : ''}: ${what}${what ? ' ' : ''}`, r.freshness === 'current' ? freshChip('current') : el('span', { className: 'chip bad', textContent: r.freshness }),
      ...(r.unrecognised ? [' ', el('span', { className: 'chip warn', textContent: 'unrecognised' })] : []));
  const inh = f.inhibitions;
  if (inh) facts.push(['Inhibitions', inh.inventory === 'unknown' && !Object.keys(inh.records).length ? 'inventory unknown: no current catalogue' : el('div', {},
    ...Object.entries(inh.records).map(([id, r]) => recordLine(id, r, r.state ? `${r.state}${r.reason && r.reason !== 'UNKNOWN' ? ` (${r.reason})` : ''}${r.countdown !== undefined && r.state !== 'CLEAR' ? `, ${r.countdown} left` : ''}` : '')),
    el('div', { className: 'small muted', textContent: inh.allClear ? 'All expected records report clear; that does not mean safe or ready.' : inh.inventory === 'unknown' ? 'Inventory unknown: no current catalogue.' : 'Not all expected records report clear.' }))]);
  if (f.measurements) facts.push(['Measurements', el('div', {}, ...Object.entries(f.measurements).map(([id, r]) =>
    recordLine(id, r, r.validity ? `${r.value ?? r.validity}${r.kind ? ` ${r.kind}` : ''}` : '')))]);
  // Its profile events as the Client shows them, in sequence order, and any it could not use or recover (GP #events).
  const ev = m.events;
  const mine = ev ? Object.entries(ev.bindings).filter(([k]) => k.startsWith(`${fk} `)) : [];
  if (ev && mine.length) facts.push(['Events', el('div', {},
    ...ev.shown.filter((x) => x.function === fk).map((x) => el('div', { textContent: `${x.sequence}: ${x.name} (${Object.entries(x.data).map(([k, v]) => `${k} ${v}`).join(', ')})` })),
    ...mine.filter(([, u]) => u === 'unusable').map(([k]) => el('div', {}, `${k.slice(fk.length + 1)} `, el('span', { className: 'chip bad', textContent: 'unusable' }))),
    el('div', { className: 'small muted', textContent: [ev.requested.length && `asked again: ${ev.requested.join(', ')}`, ev.lost.length && `lost: ${ev.lost.join(', ')}`,
      ev.setAside.length && `set aside, another instance: ${ev.setAside.join(', ')}`].filter(Boolean).join('; ') || (ev.shown.some((x) => x.function === fk) ? '' : 'No event yet.') }))]);
  // How a protective or self-activating function is shown, from its state and the vehicle's landed state.
  const flagged = [
    ...(s.attention && s.attention !== 'none' ? [el('p', { className: 'alert small' }, `Needs attention: ${s.attention}`)] : []),
    ...(s.caution && s.caution !== 'none' ? [el('p', { className: 'reading' }, `Caution: ${s.caution}`)] : []),
    ...(s.mayActivate ? [el('p', { className: 'small' }, 'Able to activate without a request.')] : []),
  ];
  if (flagged.length) flagged.at(-1)!.append(' ', el('a', { href: FLAGS_RULE, textContent: 'Read the rule' }));

  // A disarm or deactivate of a protective function removes a protection: it is not a stop.
  const removes = (op: string) => f.capabilityFlags.includes('PAYLOAD_CAPABILITY_FLAGS_PROTECTIVE') && /_(DISARM|DEACTIVATE)$/.test(op);
  // Without a supported manifest a Client sends only stops, so never the disarm or deactivate of a protective function, and no query.
  const offered = limited && f.capabilityFlags.includes('PROTECTIVE') ? [] : f.capabilityFlags.split(' | ');
  const operations = offered.map((flag) => VERBS[flag.replace('PAYLOAD_CAPABILITY_FLAGS_', '')]).filter(Boolean)
    .map(([op, verb]) => el('button', { type: 'button', textContent: removes(op) ? `${verb} (removes a protection, not a stop)` : verb, onclick: () => operate({ client: clientId, manager: managerId(key), operation: op, payloadId, functionId }) }));
  const stream = (intervalUs?: number) => () => operate({ client: clientId, manager: managerId(key), command: intervalUs === undefined
    ? { name: 'MAV_CMD_REQUEST_MESSAGE', message: 'PAYLOAD_STATE', payloadId, functionId }
    : { name: 'MAV_CMD_SET_MESSAGE_INTERVAL', message: 'PAYLOAD_STATE', intervalUs, payloadId, functionId } });
  const streams = limited ? [] : [
    el('button', { type: 'button', textContent: 'Query state', onclick: stream() }),
    el('button', { type: 'button', textContent: 'Stream every 1 s', onclick: stream(1000000) }),
    el('button', { type: 'button', textContent: 'Stream every 100 ms', onclick: stream(100000) }),
    el('button', { type: 'button', textContent: 'Remove the stream', onclick: stream(-1) }),
    ...(['INHIBIT', 'MEASUREMENT'] as const).filter((flag) => f.capabilityFlags.includes(`PAYLOAD_CAPABILITY_FLAGS_${flag}`)).map((flag) =>
      el('button', { type: 'button', textContent: `Query ${flag === 'INHIBIT' ? 'inhibitions' : 'measurements'}`, onclick: () => operate({ client: clientId, command: { name: 'MAV_CMD_REQUEST_MESSAGE', message: `PAYLOAD_${flag}`, payloadId, functionId } }) })),
  ];
  const requests = Object.entries(m.requests).filter(([, r]) => r.function === fk);
  const profile = limited ? [] : profileForms(clientId, m, key, payloadId, functionId);
  const inControl = m.control?.gcsMain === project.clients.find((p) => p.id === clientId)?.systemId;
  const outstanding = (stage: string) => !['COMPLETED', 'FAILED', 'CANCELLED', 'REJECTED', 'UNKNOWN', 'TIMED_OUT'].includes(stage);
  return [
    el('h3', { textContent: `${f.payloadLabel}: ${f.functionLabel}` }),
    el('dl', { className: 'facts' }, ...facts.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', {}, v)])),
    ...flagged,
    ...(limited ? [el('p', { className: 'reading' }, `${clientName} does not support the definition manifest of manager ${key}: it reads only each function’s identity, labels, stop flags and activation state, and can send only a generic stop of a function without PROTECTIVE. `, el('a', { href: MANIFEST_RULE, textContent: 'Read the rule' }))] : []),
    el('h4', { textContent: `Send from ${clientName}, now` }),
    ...(operations.length ? [el('div', { className: 'actions' }, ...operations)] : profile.length ? [] : [el('p', { className: 'small muted', textContent: 'No operation this Client can send.' })]),
    ...(streams.length ? [el('div', { className: 'actions' }, ...streams)] : []),
    ...(m.control && !limited ? [el('div', { className: 'actions' }, el('button', { type: 'button', textContent: inControl ? 'Release control' : 'Request control',
      onclick: () => operate({ client: clientId, manager: managerId(key), control: inControl ? 'release' : 'request' }) }))] : []),
    ...profile,
    ...(requests.length || m.withheld?.length ? [el('h4', { textContent: 'Its requests' }), el('ul', { className: 'small' },
      ...(m.withheld ?? []).map((w) => el('li', { textContent: `Not sent: ${w}${limited ? '. Without a supported manifest it sends only a generic stop.' : '.'}` })),
      ...requests.map(([id, r]) => el('li', {},
        `Request ${id}: ${r.operation}: ${r.stage}${r.result === 'UNKNOWN' ? '' : `, ${r.result}`}${r.preempting ? ` (preempted by ${r.preempting})` : ''}`,
        ...(r.output ? [': ', el('code', { textContent: r.output })] : []),
        ...(r.cancel ? [`; cancel: ${r.cancel}`] : []),
        ...(outstanding(r.stage) ? [' ', el('button', { type: 'button', textContent: `Cancel request ${id}`, onclick: () => operate({ client: clientId, cancel: Number(id) }) })] : []))))] : []),
  ];
}

/**
 * Forms for the profile actions and properties of a Function, from the profiles this Client has verified:
 * typed input is entered as JSON, and the Client sends its canonical form.
 */
function profileForms(clientId: string, m: ManagerBelief, key: string, payloadId: number, functionId: number): Node[] {
  const [system, component] = key.split('/').map(Number);
  const decl = project.payloadManagers.find((d) => d.systemId === system && d.componentId === component)
    ?.payloads.find((p) => p.payloadId === payloadId)?.functions.find((f) => f.functionId === functionId);
  const docs = (decl?.profiles ?? []).filter((d) => m.profiles?.[profileKey(d as any)] === 'verified');
  const send = (profile: Record<string, unknown>) => operate({ client: clientId, payloadId, functionId, profile } as Untimed<ClientAction>);
  /** A labelled JSON input beside the button that sends it; nothing is sent while it is not valid JSON. */
  const withInput = (label: string, verb: string, go: (input: unknown) => void) => {
    const input: HTMLInputElement = document.createElement('input');
    input.placeholder = 'JSON, e.g. {"a":1}';
    const button = el('button', { type: 'button', textContent: verb });
    button.onclick = () => {
      try { input.setCustomValidity(''); go(JSON.parse(input.value)); } catch { input.setCustomValidity('Not valid JSON'); input.reportValidity(); }
    };
    return el('div', { className: 'actions' }, el('label', {}, `${label} `, input), button);
  };
  const forms = docs.flatMap((d: any) => [
    ...(d.actions ?? []).map((a: any) => a.inputSchema
      ? withInput(`${a.name} input`, a.name, (input) => send({ action: a.actionId, input }))
      : el('div', { className: 'actions' }, el('button', { type: 'button', textContent: a.name, onclick: () => send({ action: a.actionId }) }))),
    ...(d.properties ?? []).flatMap((p: any) => [
      ...(p.readable ? [el('div', { className: 'actions' }, el('button', { type: 'button', textContent: `Read ${p.name}`, onclick: () => send({ read: p.propertyId }) }))] : []),
      ...(p.writable ? [withInput(`New ${p.name}`, `Write ${p.name}`, (input) => send({ write: p.propertyId, input }))] : []),
    ]),
  ]);
  return forms.length ? [el('h4', { textContent: 'Profile actions and properties' }), ...forms] : [];
}

const status = (text: string, errors: string[] = [], ...more: (string | Node)[]) =>
  $('io-status').replaceChildren(text, ...more, ...(errors.length ? [el('ul', {}, ...errors.map((e) => el('li', { textContent: e })))] : []));

/** Opens a Project file's text, or says why it cannot. */
function openText(text: string, from: string, ...more: Node[]) {
  const r = parseProject(text);
  if ('errors' in r) return status(`${from} is not a Project this simulator can open:`, r.errors);
  status(`Opened ${r.project.name} from ${from}. `, [], ...more);
  open(r.project);
}

async function openUrl(url: string) {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const link = `${location.href.split('#')[0]}#url=${encodeURIComponent(url)}`;
    openText(await response.text(), url, el('a', { href: link, textContent: 'Link that opens this file' }));
  } catch (e) {
    status(`Could not fetch ${url}: ${e}. The server must allow cross-origin reads, as raw.githubusercontent.com does.`);
  }
}

/** A link's Project first, then the one kept from the last visit, then the first Example. */
async function openFirst() {
  const linked = readFragment(location.hash);
  history.replaceState(null, '', location.pathname + location.search); // a reload then restores the edited Project
  if (linked && 'url' in linked) await openUrl(linked.url);
  else if (linked && 'project' in linked) status(`Opened ${linked.project.name} from the link.`), open(linked.project);
  else if (linked && 'example' in linked) {
    const chosen = examples.get(linked.example);
    if (chosen) linkedScenario = linked.scenario, open(structuredClone(chosen));
    else status(`The link names an Example this simulator does not have: ${linked.example}.`);
  } else if (linked) status('The link’s Project could not be opened:', linked.errors);
  if (project) return;
  let kept;
  try {
    kept = JSON.parse(localStorage.getItem(STORE) ?? 'null');
  } catch {} // a damaged store: start from the Example
  open(kept && typeof kept === 'object' ? kept : structuredClone(examples.values().next().value!));
}

function wireFiles() {
  $('export').onclick = () => {
    const a = el('a', {
      href: URL.createObjectURL(new Blob([exportProject(project)], { type: 'application/json' })),
      download: `${project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'}.json`,
    });
    a.click();
    URL.revokeObjectURL(a.href);
  };
  ($('import') as HTMLInputElement).onchange = async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (file) openText(await file.text(), file.name);
    (e.target as HTMLInputElement).value = '';
  };
  $('share').onclick = async () => {
    const link = $('share-link') as HTMLInputElement;
    link.value = location.href.split('#')[0] + shareFragment(project);
    link.hidden = false;
    link.select();
    try {
      await navigator.clipboard.writeText(link.value);
      status('Share link copied. It holds the whole Project; anyone with it sees exactly this.');
    } catch {
      status('Copy the share link below. It holds the whole Project; anyone with it sees exactly this.');
    }
  };
  ($('open-url') as HTMLFormElement).onsubmit = (e) => {
    e.preventDefault();
    openUrl(($('url') as HTMLInputElement).value);
  };
}

try {
  await mavlinkReady();
  exampleSelect.onchange = () => {
    const chosen = examples.get(exampleSelect.value);
    if (chosen && confirm(`Replace the Project in the editor with the ${chosen.name} Example? Export it first to keep it.`)) open(structuredClone(chosen));
    else load(); // puts the selection back
  };
  linkSelect.onchange = () => operate({ bitsPerSecond: +linkSelect.value });
  landedSelect.onchange = () => operate({ landedState: landedSelect.value });
  wireFiles();
  for (const b of document.querySelectorAll<HTMLButtonElement>('#steps button')) b.onclick = () => setStep(+b.dataset.step!);
  $('step-back').onclick = () => setStep(stepNo - 1);
  $('step-next').onclick = () => {
    if (stepNo < 4) return setStep(stepNo + 1);
    $('play').scrollIntoView({ block: 'center' });
    $('play').focus();
  };
  $('new-project').onclick = () => {
    if (confirm('Replace the Project in the editor with a new, empty one? Export it first to keep it.')) open({ version: 2, name: 'My Project', payloadManagers: [], clients: [], connector: { kind: 'direct' } });
  };
  ($('advanced') as HTMLDetailsElement).ontoggle = () => renderForm();
  setStep(1);
  $('play').onclick = () => setPlaying(!playing);
  $('step').onclick = () => { setPlaying(false); step(); };
  $('restart').onclick = () => { playhead = 0; selected = -1; setPlaying(false); render(); };
  scenarioSelect.title = 'Built-in Scenarios replay the specification’s sequences';
  await openFirst();
  loadBlocks();
} catch (e) {
  $('detail').textContent = `The simulator failed: ${e}`;
}
