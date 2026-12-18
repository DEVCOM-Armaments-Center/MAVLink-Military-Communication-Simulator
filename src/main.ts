// The simulator page: the run and its playback, and the wiring between the toolbar, the diagram,
// the detail area, the panels and the Project editor. Each of those renders in its own module.
import { manifest } from './release.ts';
import { version as SIMULATOR_VERSION } from '../package.json';
import { check } from './checkpoints.ts';
import { type Result, landedStateAt, routerOf, run } from './engine.ts';
import { DEFAULT_BPS } from './numbers.ts';
import { mavlinkReady } from './mavlink.ts';
import { type ConnectorFault, type Presets, type Project, type Scenario, situated } from './project.ts';
import presets from '../presets.json';
import { CATALOGUE_RULES, type Rule } from './rules.ts';
import { schemaErrors, timeOrderErrors } from './project-io.ts';
import { $, el, store } from './dom.ts';
import { partyName, renderDiagram } from './diagram.ts';
import { messageDetail, ruleBlock, secs } from './detail.ts';
import { type Operation, beliefsView } from './beliefs-view.ts';
import { type Blocker, stepsEditor } from './steps.ts';
import { forget, notice, projectFiles } from './files.ts';
import { plain, stepOf } from './problems.ts';
import { AIRCRAFT, requirementsMarkdown } from './validation.ts';
import { ordered } from './example-order.ts';
import { canonical } from './profiles.ts';
import { learn } from './learn.ts';
import { type Step, causeTag, lessonSteps } from './lesson.ts';
import { playback } from './playback.ts';
import { playbackControls } from './controls.ts';
import { showBubble, timeBubble } from './bubble.ts';
import { tour } from './tour.ts';

declare const __COMMIT__: string;
const { commit, pins, version } = manifest;

// shortcut: the vendored package is a local rehearsal build; drop "test build" when a published release is vendored.
$('release').textContent =
  `MAVLink-M ${version} is a test build of dialect commit ${commit.slice(0, 7)}. It is not an official release. ` +
  `The upstream definitions are from mavlink ${pins.mavlink.slice(0, 7)}, and the generator is from pymavlink ${pins.pymavlink.slice(0, 7)}. ` +
  `The manifest digest in each frame is a temporary value for this build. It is not the digest of a release. Simulator ${SIMULATOR_VERSION}, commit ${__COMMIT__}.`;

// Examples and built-in Scenarios are data files, listed at build time.
const byName = <T>(files: Record<string, { default: T }>) =>
  new Map(Object.entries(files).map(([path, m]) => [path.split('/').pop()!.slice(0, -5), m.default]));
const examples = ordered(byName(import.meta.glob<{ default: Project }>('../examples/*.json', { eager: true })));
// Each built-in Scenario keeps its file name as `key`, its stable address (#example=…&scenario=…).
const scenarios = [...byName(import.meta.glob<{ default: Scenario & { example: string } }>('../scenarios/*.json', { eager: true }))].map(([key, s]) => ({ ...s, key }));
/** A Scenario the address asks for, chosen once its Example is open. */
let linkedScenario: string | undefined;
const FREE_RUN: Scenario = { name: 'Free run (30 s)', untilMs: 30000 };
/** A first visit opens the simplest Example. */
const FIRST_EXAMPLE = 'flashlight';

const exampleSelect = $('example') as HTMLSelectElement;
const scenarioSelect = $('scenario') as HTMLSelectElement;
const linkSelect = $('link') as HTMLSelectElement;
const landedSelect = $('landed') as HTMLSelectElement;
exampleSelect.append(el('option', { value: '', textContent: 'None: your own Project' }));
for (const [key, p] of examples) exampleSelect.append(el('option', { value: key, textContent: p.name }));

/** No run: the Project cannot be simulated. */
const NO_RUN: Result = { refusals: [], requirements: [], tiers: {}, catalogues: {}, transfers: [], parties: [], log: [], endMs: 0 };

let project = undefined as unknown as Project;
/** The Project as last opened, to tell whether the visitor has changed it since. */
let opened = '';
let example = '';
let scenario: Scenario | undefined;
/** The Project of the run on screen: the visitor's, with the Scenario's Situation applied. */
const ran = () => (scenario ? situated(project, scenario) : project);
let result: Result = NO_RUN;
/** Why the Project cannot run: schema errors and refusals. */
let blockers: Blocker[] = [];
let checks: ReturnType<typeof check> = [];
let playhead = 0; // virtual ms of the newest message on show
let selected = -1;
/** The run as steps, one message (or MAVLink FTP transfer) each, with rule-text Bubbles: the same playback as Learn. */
let runSteps: Step[] = [];
let player = playback([], () => {}); // paused: Build waits for Play
/** Back, Pause or Play, Next, the step count and the pace, as in Learn; in the top bar. */
const controls = playbackControls(() => player);
$('run-controls').replaceWith(controls.node);
/** How many messages of the log the step on show reaches. */
let upto = 0;
/** How many are on show: the arrows that played stay while an earlier one has the Bubble again, as in Learn. */
let reached = 0;
/** An item other than a message shown in the detail area; `live` ones are rebuilt as the run plays. */
let pinned: { key: string; live?: boolean; build: () => (string | Node)[] } | null = null;
let shownDetail = ''; // the key of what the detail area holds, so it is rebuilt only when that changes
/** MAVLink FTP transfers shown frame by frame; the others are one row each. */
const expanded = new Set<number>();
/** The visitor's last action while paused, until the run moves on: [messages shown then, what it waits for]. */
let queued: [number, string] | null = null;

const STORE = 'payload-connector-sim:project';

const steps = stepsEditor({
  project: () => project,
  edited: (p) => {
    if (canonical(p) === canonical(project)) return steps.setProblems(blockers); // nothing changed: keep the run, mark loose blocks again
    project = p;
    steps.renderForm();
    load();
  },
  formEdited: () => load(),
  showRule: (key, title, rule) => pin(key, () => [el('h3', { textContent: title }), ...ruleBlock(rule)]),
  toRun: () => controls.toggle.focus({ focusVisible: true } as FocusOptions), // a ring, though the visitor clicked
});
const files = projectFiles({ project: () => project, open: (p) => open(p), openExample: (key, scenarioKey) => {
  const chosen = examples.get(key);
  if (chosen) linkedScenario = scenarioKey, open(structuredClone(chosen));
  return !!chosen;
} });

/** Opens a Project in the editor and the simulator, from the start of its first Scenario. */
function open(p: Project, quiet = false) {
  project = p;
  opened = canonical(p);
  scenario = undefined;
  expanded.clear();
  if (!quiet) forget();
  steps.setStep(1);
  refresh();
}

/** The Project changed other than through the blocks: show it in them and the form, and replay it. */
function refresh() {
  steps.show(project);
  load();
}

// Compared by canonical JSON: the blocks write a Project's keys in another order than its file.
/** True when the Project differs from the one last opened. */
const changed = () => canonical(project) !== opened;

/** After every change: keep the Project, check it, and replay it. */
function load() {
  store.set(STORE, JSON.stringify(project)); // not kept: the next visit starts from the first Example
  const json = canonical(project);
  example = [...examples].find(([, p]) => canonical(p) === json)?.[0] ?? '';
  exampleSelect.value = example;
  const schema = schemaErrors(project);
  const errors = schema.length ? schema : timeOrderErrors(project);
  if (errors.length) {
    // The run on screen would be another Project's: clear it, and say why there is none.
    blockers = errors;
    steps.setProblems(blockers);
    result = NO_RUN;
    clear();
    renderRequirements();
    return render();
  }
  // A feature that needs a catalogue gets one in the run (engine.ts) and in the exported file (files.ts), not in the blocks.
  // The specification's built-in Scenarios replay an Example as shipped; an edited Project runs freely.
  // The Project's own Scenarios come first; the one running stays chosen while the Project is edited.
  const options = [...(project.scenarios ?? []), ...scenarios.filter((s) => s.example === example), FREE_RUN];
  scenarioSelect.replaceChildren(...options.map((s, i) => el('option', { value: String(i), textContent: s.name })));
  scenarioSelect.onchange = () => { expanded.clear(); start(options[+scenarioSelect.value]); };
  const linked = options.findIndex((s) => 'key' in s && s.key === linkedScenario);
  if (linkedScenario && linked < 0) notice(`The link names a Scenario that this Example does not have: ${linkedScenario}. The simulator shows the first Scenario.`, { failed: true });
  linkedScenario = undefined;
  const kept = linked >= 0 ? linked : Math.max(0, options.findIndex((s) => s.name === scenario?.name));
  scenarioSelect.value = String(kept);
  const was = !player.paused;
  start(options[kept]);
  setPlaying(was); // an edit while the run plays: the new run plays from its start
  address();
}

/** In Build, an Example and its built-in Scenario have a stable address to cite; an edited Project has none. */
function address() {
  if ($('build').hidden) return; // Learn keeps its own address (learn.ts)
  const s = scenario && 'key' in scenario ? `&scenario=${scenario.key}` : '';
  history.replaceState(null, '', location.pathname + location.search + (example ? `#example=${example}${s}` : ''));
}

/** No run on show: an empty, paused playback, and nothing selected. */
function clear() {
  player.stop(); // the old run's next step must not show
  runSteps = [];
  player = playback([], () => {});
  controls.update();
  upto = 0;
  reached = 0;
  checks = [];
  playhead = 0;
  selected = -1;
  pinned = null;
  shownDetail = '';
  queued = null;
}

function start(s: Scenario, at = 0) {
  scenario = s;
  clear();
  try {
    result = run(project, scenario);
  } catch (e) {
    result = NO_RUN;
    render();
    return $('requirements').replaceChildren(el('p', { textContent: `The simulator cannot run this Project: ${e}` }));
  }
  checks = check(result, scenario.checkpoints);
  blockers = result.refusals.map((r) => ({ path: r.at ?? '', message: r.text, rule: r.rule }));
  steps.setProblems(blockers);
  showRouter();
  runSteps = lessonSteps(result).steps;
  player = playback(runSteps, show, (ms, done) => timeBubble($('diagram'), ms, done));
  playhead = at; // the detail area starts on the Scenario, not on a message
  renderRequirements();
  // The first step, paused; a replay from `at` shows the last step before it, as it was on show.
  const back = runSteps.filter((s) => result.log[s.entries.at(-1)!].receivedMs <= at).length - 1; // steps are in time order
  if (runSteps.length) player.go(Math.max(0, back));
  else render();
}

/** Shows step `i` of the run: its messages, its row selected, its Bubble. */
function show(i: number) {
  const s = runSteps[i];
  if (!s) return;
  upto = s.entries.at(-1)! + 1;
  reached = Math.max(reached, upto);
  playhead = result.log[upto - 1].receivedMs;
  selected = s.entries[0];
  pinned = null;
  controls.update();
  render();
}

/** The step that shows log entry `i`. */
const stepOfEntry = (i: number) => runSteps.findIndex((s) => s.entries.includes(i));

/** Shows an item other than a message in the detail area. */
function pin(key: string, build: () => (string | Node)[], live = false) {
  pinned = { key, live, build };
  render();
}

/** A one-line item that opens its detail in the detail area. */
function item(key: string, label: (string | Node)[], build: () => (string | Node)[], live = false) {
  const b = el('button', { type: 'button', className: 'item' }, el('span', { className: 'label' }, ...label));
  b.dataset.key = key;
  b.onclick = () => pin(key, build, live);
  return el('li', {}, b);
}

/** What each Payload Manager must implement: a summary per manager that expands to its items. */
function renderRequirements() {
  const ruleItem = (key: string, text: string, r: Rule) =>
    item(key, [text, ...(r.reading ? [' ', el('span', { className: 'chip warn', textContent: 'interpretation' })] : [])], () => [el('h3', { textContent: text }), ...ruleBlock(r)]);
  if (blockers.length) {
    return $('requirements').replaceChildren(el('p', { className: 'muted small', textContent: 'The requirements show when the Project can run. The errors are in "Cannot run yet", in the Project editor.' }));
  }
  const aircraft = result.requirements.filter((r) => r.manager === AIRCRAFT);
  $('requirements').replaceChildren(el('p', { className: 'small muted', textContent: 'The parent connector specification puts the Payload Manager on the payload side of the Connector. When you demate the payload, the Payload Manager and its link also stop.' }), ...Object.entries(result.tiers).map(([id, tier]) => {
    const own = result.requirements.filter((r) => r.manager === id);
    const groups = [...new Set(own.map((r) => r.group))];
    const catalogue = result.catalogues[id];
    return el('details', { className: 'manager' },
      el('summary', {}, el('h3', { textContent: result.parties.find((p) => p.id === id)?.name ?? id }), ' ', (tier === 'Runtime-only Payload Manager' ? el('a', { className: 'chip tier', href: 'docs/notes/runtime-only-payload-manager.html', title: 'Simulator interpretation: the dialect does not define this tier.', textContent: `${tier} (interpretation)` }) : el('span', { className: 'chip tier', textContent: tier })), ' ', el('span', { className: 'muted small', textContent: `${own.length} requirements` })),
      // Only a Catalogue Payload Manager offers its catalogue; why it is needed, and its export, open in the detail area.
      ...(catalogue ? [el('ul', { className: 'items' }, item(`catalogue ${id}`, [`Catalogue: ${catalogue.bytes} bytes`], () => [
        el('h3', { textContent: `Catalogue: ${catalogue.bytes} bytes` }),
        ...(catalogue.reasons.length ? [el('p', {}, 'The simulator added this catalogue for these reasons: ', catalogue.reasons.join(' ')), ...ruleBlock(CATALOGUE_RULES.needed)] : []),
        el('div', { className: 'actions' }, el('button', { type: 'button', textContent: 'Export the catalogue', onclick: () => exportCatalogue(id, catalogue.json) })),
      ]))] : []),
      ...groups.flatMap((g) => [el('h4', { className: 'small muted', textContent: g }),
        el('ul', { className: 'items' }, ...own.filter((r) => r.group === g).map((r) => ruleItem(`requirement ${own.indexOf(r)} ${id}`, r.text, r.rule)))]),
    );
  }), el('details', { className: 'manager' }, el('summary', {}, el('h3', { textContent: 'Aircraft side' }), ' ', el('span', { className: 'muted small', textContent: `${aircraft.length} requirements` })),
    el('ul', { className: 'items' }, ...aircraft.map((r, i) => ruleItem(`requirement ${i} ${AIRCRAFT}`, r.text, r.rule)))),
  el('div', { className: 'actions' }, el('button', { type: 'button', textContent: 'Export the requirements (Markdown)', onclick: () => {
    const a = el('a', { href: URL.createObjectURL(new Blob([requirementsMarkdown(project, result)], { type: 'text/markdown' })), download: `${project.name}-requirements.md` });
    a.click();
    URL.revokeObjectURL(a.href);
  } })));
}

/** Downloads a manager's catalogue as published at startup: valid against the dialect's catalogue schema. */
function exportCatalogue(id: string, json: string) {
  const a = el('a', { href: URL.createObjectURL(new Blob([json], { type: 'application/json' })), download: `${id}-payloads.json` });
  a.click();
  URL.revokeObjectURL(a.href);
}

/** Replays the run with `change` made to the Scenario at the playhead; the detail area keeps what it had open. */
function replay(change: (s: Scenario, atMs: number) => Partial<Scenario>, what: string) {
  if (!scenario) return;
  const atMs = Math.round(playhead);
  const wasPlaying = !player.paused;
  const keep = pinned;
  const shownBefore = upto;
  start({
    ...scenario,
    name: `${scenario.name.replace(/ \(your requests\)$/, '')} (your requests)`,
    untilMs: Math.max(scenario.untilMs, atMs + 15000),
    ...change(scenario, atMs),
    checkpoints: [], // the specification's checkpoints no longer describe this run
  }, atMs);
  pinned = keep;
  // Paused, nothing shows until the run moves on: say so where the visitor acted.
  if (!wasPlaying) queued = [shownBefore, `${what} at ${secs(atMs)}. Push Play or Next to see it.`];
  render();
  setPlaying(wasPlaying);
}

/** The visitor acts as a Client's operator, or changes the link speed or landed state. */
function operate(action: Operation | { bitsPerSecond: number } | { landedState: string }) {
  replay((s, atMs) => ('bitsPerSecond' in action
    ? { linkSpeeds: [...(s.linkSpeeds ?? []), { atMs, bitsPerSecond: action.bitsPerSecond }] }
    : 'landedState' in action
      ? { landedStates: [...(s.landedStates ?? []), { atMs, landedState: action.landedState }] }
      : { actions: [...(s.actions ?? []), { atMs, ...action } as any] }), 'Sent');
}

/** The visitor applies a Connector Fault at the playhead. */
function inject(fault: Record<string, unknown>) {
  replay((s, atMs) => ({ faults: [...(s.faults ?? []), { atMs, ...fault } as ConnectorFault] }), 'Fault started');
}

// Each control's label, and the Connector Fault it applies. The diagram's fault notes use the same words (view.ts).
const FAULTS: [string, (manager: string, payloadId: number) => Record<string, unknown>][] = [
  ['Drop the next message to the Client', () => ({ fault: 'drop', direction: 'downlink' })],
  ['Drop the next message to the Payload Manager', () => ({ fault: 'drop', direction: 'uplink' })],
  ['Delay the next message to the Client by 1 s', () => ({ fault: 'delay', direction: 'downlink', delayMs: 1000 })],
  ['Duplicate the next message to the Payload Manager', () => ({ fault: 'duplicate', direction: 'uplink' })],
  ['Stop the downlink', () => ({ fault: 'link-down', direction: 'downlink' })],
  ['Stop the uplink', () => ({ fault: 'link-down', direction: 'uplink' })],
  ['Start the downlink and the uplink', () => ({ fault: 'link-up', direction: 'both' })],
  ['Restart the Payload Manager', (manager) => ({ fault: 'restart', manager })],
  ['Replace the payload behind the Payload Manager', (manager, payloadId) => ({ fault: 'hot-swap', manager, payloadId })],
  ['Demate the payload and its Payload Manager', (manager) => ({ fault: 'demate', manager })],
  ['Mate the payload and its Payload Manager', (manager) => ({ fault: 'mate', manager })],
];
const faultSelect = $('fault') as HTMLSelectElement;
faultSelect.replaceChildren(...FAULTS.map(([label], i) => el('option', { value: String(i), textContent: label })));
$('apply-fault').onclick = () => {
  // A payload-side event is of the Payload Manager in the selected message, else of the first one.
  const e = result?.log[selected];
  const m = ran().payloadManagers.find((pm) => e && [e.from, ...e.to].some((id) => id === pm.id || id === `${pm.id}-device`)) ?? ran().payloadManagers[0];
  inject(FAULTS[+faultSelect.value][1](m.id, m.payloads[0].payloadId));
};

/** Which directions of the link are down at `ms`, from the run's link faults. */
function linkDown(ms: number) {
  const down = { uplink: false, downlink: false };
  for (const f of (scenario?.faults ?? []).filter((x) => x.atMs <= ms).sort((a, b) => a.atMs - b.atMs)) {
    if (f.fault !== 'link-down' && f.fault !== 'link-up') continue;
    const d = 'direction' in f && f.direction && f.direction !== 'both' ? [f.direction] as const : ['uplink', 'downlink'] as const;
    for (const x of d) down[x] = f.fault === 'link-down';
  }
  return down.uplink && down.downlink ? 'Downlink and uplink stopped' : down.uplink ? 'Uplink stopped' : down.downlink ? 'Downlink stopped' : '';
}

// Router presets are data (presets.json): picking one writes its Router settings into the Project.
const ROUTERS = (presets as Presets).routers;
const routerSelect = $('router') as HTMLSelectElement;
/** The preset the run's Router was taken from, while its settings are still that preset's. */
const routerPreset = () => {
  const r = scenario && routerOf(project, scenario);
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
  const r = scenario && routerOf(project, scenario);
  const preset = routerPreset();
  routerSelect.replaceChildren(
    el('option', { value: '', textContent: 'None' }),
    ...ROUTERS.map((p) => el('option', { value: p.id, textContent: p.name })),
    ...(r && !preset ? [el('option', { value: 'custom', textContent: `Custom: ${r.behaviour.replace(/-/g, ' ')}` })] : []),
  );
  routerSelect.value = preset?.id ?? (r ? 'custom' : '');
}

/** The link speed at the playhead. */
const linkAt = (ms: number) =>
  (scenario?.linkSpeeds ?? []).filter((l) => l.atMs <= ms).sort((a, b) => a.atMs - b.atMs).at(-1)?.bitsPerSecond
  ?? project.connector.bitsPerSecond ?? DEFAULT_BPS;

/** Plays the run on from the step on show, or pauses it with the Bubble open. */
function setPlaying(on: boolean) {
  player.paused = !on;
  controls.update();
}

const beliefs = beliefsView({
  project: ran,
  result: () => result,
  operate,
  item,
  queued: () => (queued && player.paused && upto === queued[0] ? queued[1] : null),
});

/** Before any message is selected: what this run shows and what to do first. */
const firstDetail = () => blockers.length || !scenario
  ? [el('h3', { textContent: 'This Project cannot run yet' }), el('p', { className: 'small', textContent: 'Correct the errors in "Cannot run yet" in the Project editor. The run starts when there are no errors.' })]
  : [
    el('h3', { textContent: scenario.name }),
    ...(scenario.description ? [el('p', { className: 'small', textContent: scenario.description })] : []),
    ...(scenario.rule ? [el('p', { className: 'small' }, el('a', { href: scenario.rule, textContent: 'Read the specification sequence' }))] : []),
    el('p', { className: 'small muted', textContent: 'Push Play or Next to send the first message. Then select a message, a Function or a requirement. The details show here.' }),
  ];

/** The diagram's text while it has no row: how to start, or why the Project cannot run, with a way to the step that fixes it. */
function emptyDiagram(): (string | Node)[] {
  if (!blockers.length) return [el('p', { textContent: 'There are no messages. Push Play. To show one message at a time, push Next.' })];
  const first = blockers[0];
  const n = stepOf(first.path);
  return [
    el('p', {}, el('strong', { textContent: 'This Project cannot run yet. ' }), plain(first, project), blockers.length > 1 ? ` (and ${blockers.length - 1} more errors)` : ''),
    el('button', { type: 'button', textContent: `Go to step ${n}`, onclick: () => steps.setStep(n, true) }),
  ];
}

/** The parts of the page that follow the playhead between messages. */
function renderClock() {
  if (scenario) linkSelect.value = String(linkAt(playhead));
  if (scenario) landedSelect.value = landedStateAt(project, scenario, playhead) ?? 'MAV_LANDED_STATE_UNDEFINED';
  const down = linkDown(playhead);
  $('link-state').textContent = down;
  $('link-state').hidden = !down;
}

function render() {
  const blocked = blockers.length > 0;
  for (const id of ['apply-fault', 'fault', 'link', 'landed']) ($(id) as HTMLButtonElement).disabled = blocked;
  renderClock();
  const shown = result.log.slice(0, reached);
  const name = (id: string) => partyName(result, id);
  renderDiagram($('diagram'), {
    shown, result, selected: pinned ? -1 : selected, expanded, empty: emptyDiagram(),
    choose(i, group) {
      if (group !== undefined) expanded.has(group) ? expanded.delete(group) : expanded.add(group);
      player.go(stepOfEntry(i)); // an earlier arrow: its Bubble again, and on from there
      selected = i;
      render();
    },
  });
  const k = pinned ? -1 : stepOfEntry(selected);
  if (k >= 0) showBubble($('diagram'), runSteps[k], result, () => $('detail-pane').focus(), causeTag(runSteps[k], runSteps, result));

  // Checkpoints, marked met once the playhead has passed the message that met them; a met one selects its message.
  let met = 0;
  $('checkpoints').replaceChildren(...checks.map((c) => {
    const passed = c.met && c.at! < upto;
    if (passed) met++;
    const text = `${passed ? '✓ ' : c.met ? '… ' : '✗ '}${c.label}`;
    const li = el('li', { className: passed ? 'met' : c.met ? 'pending' : 'missed' });
    li.append(passed ? el('button', { type: 'button', className: 'link', textContent: text, onclick: () => {
      player.go(stepOfEntry(c.at!));
      selected = c.at!;
      render();
      $('diagram').querySelector('.row.selected')?.scrollIntoView({ block: 'nearest' });
    } }) : text);
    return li;
  }));
  $('checkpoints-count').textContent = `${met} of ${checks.length} met`;
  $('checkpoints-count').className = `chip${met === checks.length ? ' good' : checks.some((c) => !c.met) ? ' bad' : ''}`;
  $('checkpoints-section').hidden = !checks.length;

  $('beliefs').replaceChildren(...beliefs.render(result.log[upto - 1]?.beliefs ?? {}));

  // The detail area holds one thing: the pinned item, else the selected message, else how to start.
  const e = shown[selected];
  const key = pinned ? pinned.key : e ? `message ${selected}` : `first ${blocked}`;
  // A live item is not rebuilt under a field the visitor is typing in.
  if (key !== shownDetail || (pinned?.live && !document.activeElement?.matches('#detail :is(input, select, textarea)'))) {
    $('detail').replaceChildren(...(pinned ? pinned.build() : e ? messageDetail(e, { project: ran(), name, routerPreset: routerPreset() }) : firstDetail()));
    if (key !== shownDetail) $('detail-pane').scrollTop = 0;
  }
  shownDetail = key;
  for (const b of document.querySelectorAll<HTMLElement>('.item')) b.classList.toggle('selected', !!pinned && b.dataset.key === pinned.key);
}

new ResizeObserver(() => { if (project) render(); }).observe($('diagram'));

// Info popovers and menus: one open at a time, closed by Escape or a click outside.
const infos = () => [...document.querySelectorAll<HTMLDetailsElement>('details.info, details.menu')];
for (const d of infos()) d.addEventListener('toggle', () => { if (d.open) for (const o of infos()) if (o !== d) o.open = false; });
document.addEventListener('click', (e) => { for (const d of infos()) if (d.open && !d.contains(e.target as Node)) d.open = false; });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  for (const d of infos()) if (d.open) { d.open = false; d.querySelector('summary')!.focus(); }
});

/** Asks before replacing a Project the visitor has changed; an unchanged one is replaced at once. */
const mayReplace = (what: string) => !changed() || confirm(`CAUTION: Export your Project first to keep your changes. ${what} replaces your changed Project. Select OK to continue.`);

/** A tab list: one tab's panel on show; arrow keys move between the tabs. Returns the function that shows a tab. */
function tablist(tabs: HTMLElement[], shown: (tab: HTMLElement) => void) {
  const pick = (tab: HTMLElement) => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute('aria-controls')!).hidden = !on;
    }
    shown(tab);
  };
  for (const t of tabs) {
    t.onclick = () => pick(t);
    t.onkeydown = (k) => {
      const to = { ArrowRight: 1, ArrowLeft: -1 }[k.key];
      if (to === undefined) return;
      const next = tabs[(tabs.indexOf(t) + to + tabs.length) % tabs.length];
      next.focus();
      pick(next);
    };
  }
  return pick;
}

// Learn | Build. Only the tab on show plays.
let lessons: ReturnType<typeof learn> | undefined;
/** Learn plays on; on the first entry, its tour holds the first step until it ends. */
const enterLearn = () => { lessons?.resume(); if (tour('learn', true, () => lessons?.resume())) lessons?.pause(); };
const showTab = tablist([$('tab-learn'), $('tab-build')], (tab) => {
  if (tab.id === 'tab-build') {
    lessons?.pause();
    if (project) steps.show(project); // the blocks size themselves only while on show
    tour('build', true);
  } else {
    setPlaying(false);
    enterLearn();
  }
  if (project) address();
});
// Diagram | Requirements, beside the blocks; the detail area under both.
$('detail-size').onclick = () => {
  const big = $('detail-size').closest('.watch')!.classList.toggle('big-detail');
  $('detail-size').setAttribute('aria-pressed', String(big));
  $('detail-size').textContent = big ? 'Make smaller' : 'Make larger';
};
tablist([$('tab-diagram'), $('tab-requirements')], () => {});
/** A link to a Project or an Example opens Build; any other visit opens Learn. */
const linked = /(^#|&)(url|example|project)=/.test(location.hash);

// Theme: System follows the computer's setting; the inline script in index.html applies a kept choice before the first paint.
const THEME = 'payload-connector-sim:theme';
const themeSelect = $('theme') as HTMLSelectElement;
themeSelect.value = store.get(THEME) ?? '';
themeSelect.onchange = () => {
  if (themeSelect.value) document.documentElement.dataset.theme = themeSelect.value;
  else delete document.documentElement.dataset.theme;
  store.set(THEME, themeSelect.value);
};

try {
  // The diagram measures its labels in the site's font: wait for it, but never longer than a second.
  await Promise.race([Promise.all(['13px', '600 12px', '11px'].map((f) => document.fonts.load(`${f} "IBM Plex Sans"`))), new Promise((r) => setTimeout(r, 1000))]);
  await mavlinkReady();
  exampleSelect.onchange = () => {
    const chosen = examples.get(exampleSelect.value);
    if (chosen && mayReplace(`The ${chosen.name} Example`)) open(structuredClone(chosen));
    else exampleSelect.value = example; // nothing else changes
  };
  linkSelect.onchange = () => operate({ bitsPerSecond: +linkSelect.value });
  landedSelect.onchange = () => operate({ landedState: landedSelect.value });
  $('new-project').onclick = () => {
    if (mayReplace('An empty Project')) open({ version: 2, name: 'My Project', payloadManagers: [], clients: [], connector: { kind: 'direct' } });
  };
  steps.setStep(1);
  scenarioSelect.title = 'Built-in Scenarios replay the sequences of the specification.';
  // A link's Project first, then the one kept from the last visit, then the first Example.
  await files.openLinked();
  if (!project) {
    let kept;
    try {
      kept = JSON.parse(store.get(STORE) ?? 'null');
    } catch {} // a damaged store: start from the Example
    open(kept && typeof kept === 'object' ? kept : structuredClone(examples.get(FIRST_EXAMPLE) ?? examples.values().next().value!), true);
  }
  steps.loadBlocks();
  lessons = learn(examples, scenarios, (p) => {
    if (!mayReplace('The Project of the Lesson')) return;
    open(p);
    $('tab-build').focus(); // the button goes with Learn: keep the keyboard's place
    showTab($('tab-build'));
  });
  $('show-tour').onclick = () => tour('build');
  $('show-learn-tour').onclick = () => { lessons?.pause(); tour('learn', false, () => lessons?.resume()); };
  if (linked) showTab($('tab-build'));
  else enterLearn();
} catch (e) {
  $('detail').textContent = $('learn-diagram').textContent = `The simulator failed: ${e}`;
}
