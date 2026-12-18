import { commit, pins, version } from '../release/mavlink-m-0.0.0-manifest.json';
import { check } from './checkpoints.ts';
import { type LogEntry, type Result, landedStateAt, run } from './engine.ts';
import { mavlinkReady } from './mavlink.ts';
import type { ManagerBelief } from './client.ts';
import type { ClientAction, ConnectorFault, Project, Scenario } from './project.ts';
import { DEFAULT_BPS } from './engine.ts';
import type { Rule } from './rules.ts';
import { CATALOGUE_RULES, catalogueDocument, catalogueReasons } from './catalogue.ts';
import { describe } from './ftp.ts';
import { projectForm } from './editor.ts';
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
  `Upstream definitions pinned at mavlink ${pins.mavlink.slice(0, 7)}, generator pymavlink ${pins.pymavlink.slice(0, 7)}.`;

// Examples and built-in Scenarios are data files, listed at build time.
const byName = <T>(files: Record<string, { default: T }>) =>
  new Map(Object.entries(files).map(([path, m]) => [path.split('/').pop()!.slice(0, -5), m.default]));
const examples = byName(import.meta.glob<{ default: Project }>('../examples/*.json', { eager: true }));
const scenarios = [...byName(import.meta.glob<{ default: Scenario & { example: string } }>('../scenarios/*.json', { eager: true })).values()];
const FREE_RUN: Scenario = { name: 'Free run (30 s)', untilMs: 30000 };

const exampleSelect = $('example') as HTMLSelectElement;
const scenarioSelect = $('scenario') as HTMLSelectElement;
const speedSelect = $('speed') as HTMLSelectElement;
const linkSelect = $('link') as HTMLSelectElement;
const landedSelect = $('landed') as HTMLSelectElement;
exampleSelect.append(el('option', { value: '', textContent: 'None: your own Project' }));
for (const [key, p] of examples) exampleSelect.append(el('option', { value: key, textContent: p.name }));

let project: Project;
let showErrors: ReturnType<typeof projectForm>['showErrors'];
let scenario: Scenario;
let result: Result;
let checks: ReturnType<typeof check> = [];
let playhead = 0; // virtual ms
let selected = -1;
let playing = false;
/** MAVLink FTP transfers shown frame by frame; the others are one collapsed row each. */
const expanded = new Set<number>();

const STORE = 'payload-connector-sim:project';

/** Opens a Project in the editor and the simulator. */
function open(p: Project) {
  project = p;
  editProject();
}

/** Renders the form for the Project; adding or removing items renders it again. */
function editProject() {
  const f = projectForm(schema, project as any, (structural) => (structural ? editProject() : load()));
  showErrors = f.showErrors;
  $('editor').replaceChildren(f.form);
  load();
}

/** After every change: keep the Project, check it, and replay it. */
function load() {
  localStorage.setItem(STORE, JSON.stringify(project));
  const json = JSON.stringify(project);
  const example = [...examples].find(([, p]) => JSON.stringify(p) === json)?.[0] ?? '';
  exampleSelect.value = example;
  const errors = schemaErrors(project);
  const unplaced = showErrors(errors);
  if (errors.length) {
    setPlaying(false);
    return $('requirements').replaceChildren(
      el('p', { textContent: 'The Project is incomplete or does not match the Project schema; the form marks each problem.' }),
      ...(unplaced.length ? [el('ul', { id: 'refusals' }, ...unplaced.map((e) => el('li', { textContent: `${e.path || 'Project'}: ${e.message}` })))] : []),
    );
  }
  // A feature that needs a catalogue adds one to the Project itself, so that it is kept, exported and editable.
  const needing = project.payloadManagers.filter((m) => !m.catalogue && catalogueReasons(m).length);
  for (const m of needing) m.catalogue = catalogueDocument(m, m.payloads, 1);
  if (needing.length) return editProject();
  // The specification's built-in Scenarios replay an Example as shipped; an edited Project runs freely.
  const options = [...scenarios.filter((s) => s.example === example), FREE_RUN];
  scenarioSelect.replaceChildren(...options.map((s, i) => el('option', { value: String(i), textContent: s.name })));
  scenarioSelect.onchange = () => start(options[+scenarioSelect.value]);
  start(options[0]);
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
  $('scenario-about').replaceChildren(
    ...(scenario.description ? [scenario.description, ' '] : []),
    ...(scenario.rule ? [el('a', { href: scenario.rule, textContent: 'Specification sequence' })] : []),
  );
  playhead = at;
  selected = visible() - 1;
  setPlaying(false);
  renderRequirements();
  render();
}

/** The refusals of an invalid Project, or what each Payload Manager must implement; factual costs only, no RAM estimates. */
function renderRequirements() {
  const rule = (r: Rule) => [' ', el('a', { href: r.href, textContent: 'Read the rule' }), ...(r.reading ? [' ', el('em', { textContent: '(simulator’s reading)', title: r.reading })] : [])];
  if (result.refusals.length) {
    return $('requirements').replaceChildren(
      el('p', { textContent: 'This configuration is refused before simulation, because the specification forbids it:' }),
      el('ul', { id: 'refusals' }, ...result.refusals.map((r) => el('li', {}, r.text, ...rule(r.rule)))),
    );
  }
  $('requirements').replaceChildren(...Object.entries(result.tiers).map(([id, tier]) => {
    const own = result.requirements.filter((r) => r.manager === id);
    const groups = [...new Set(own.map((r) => r.group))];
    const catalogue = result.catalogues[id];
    return el('section', {},
      el('h3', {}, result.parties.find((p) => p.id === id)?.name ?? id, ' ', el('span', { className: 'badge' }, tier)),
      // Only a Catalogue Payload Manager offers its catalogue; the reasons stay folded away.
      ...(catalogue ? [el('details', {},
        el('summary', {}, `Catalogue: ${catalogue.bytes} bytes${catalogue.reasons.length ? ', and why it is needed' : ''}`),
        ...(catalogue.reasons.length ? [el('p', {}, 'Added because ', catalogue.reasons.join(' '), ...rule(CATALOGUE_RULES.needed))] : []),
        el('button', { type: 'button', textContent: 'Export catalogue', onclick: () => exportCatalogue(id, catalogue.json) }),
      )] : []),
      ...groups.flatMap((g) => [el('h4', { textContent: g }), el('ul', {}, ...own.filter((r) => r.group === g).map((r) => el('li', {}, r.text, ...rule(r.rule))))]),
    );
  }));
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
  setPlaying(wasPlaying);
}

/** The visitor applies a Connector Fault at the playhead: the run is replayed with it added. */
function inject(fault: Record<string, unknown>) {
  const atMs = Math.round(playhead);
  const wasPlaying = playing;
  start({
    ...scenario,
    name: `${scenario.name.replace(/ \(your requests\)$/, '')} (your requests)`,
    untilMs: Math.max(scenario.untilMs, atMs + 15000),
    faults: [...(scenario.faults ?? []), { atMs, ...fault } as ConnectorFault],
    checkpoints: [],
  }, atMs);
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
  ['Hot-swap the payload', (manager, payloadId) => ({ fault: 'hot-swap', manager, payloadId })],
];
const faultSelect = $('fault') as HTMLSelectElement;
faultSelect.replaceChildren(...FAULTS.map(([label], i) => el('option', { value: String(i), textContent: label })));
$('apply-fault').onclick = () => {
  const m = project.payloadManagers[0];
  inject(FAULTS[+faultSelect.value][1](m.id, m.payloads[0].payloadId));
};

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

// One summary per message, for its arrow label.
function summary(e: LogEntry): string {
  const f = e.fields as Record<string, any>;
  const short = (v: string) => String(v).replace(/^(MAV_RESULT|PAYLOAD_CATALOGUE_STATE|MAV_CMD|PAYLOAD_OPERATION_STAGE|PAYLOAD_OPERATION_RESULT|PAYLOAD_OPERATION|PAYLOAD_ACTIVATION_STATE|PAYLOAD_CHANGE_SOURCE)_/, '');
  if (e.name === 'COMMAND_LONG') return `${short(f.command)}(${String(f.param1).replace(/^\d+ \((.*)\)$/, '$1')})`;
  if (e.name === 'COMMAND_ACK') return `COMMAND_ACK(${short(f.result)})`;
  if (e.name === 'PAYLOAD_CATALOGUE_STATUS') return `PAYLOAD_CATALOGUE_STATUS(${short(f.catalogue_state)}${f.request_id ? `, request=${f.request_id}` : ''})`;
  if (e.name === 'PAYLOAD_INFO') return `PAYLOAD_INFO(payload ${f.payload_id}, function ${f.function_id})`;
  if (e.name === 'PAYLOAD_OPERATION_REQUEST') {
    const noBasis = f.time_basis === 'PAYLOAD_TIME_BASIS_UNKNOWN' ? ', time_basis=UNKNOWN' : '';
    return `PAYLOAD_OPERATION_REQUEST(request=${f.request_id}, ${short(f.operation)}, function ${f.function_id}${noBasis})`;
  }
  if (e.name === 'TIMESYNC') return f.tc1 === '0' ? 'TIMESYNC(tc1=0, ts1=its own time)' : `TIMESYNC(tc1=${(Number(f.tc1) / 1e9).toFixed(3)} s, ts1 returned)`;
  if (e.name === 'PAYLOAD_OPERATION_STATUS') {
    const result = f.result === 'PAYLOAD_OPERATION_RESULT_UNKNOWN' ? '' : `, ${short(f.result)}`;
    return `PAYLOAD_OPERATION_STATUS(request=${f.request_id}, ${short(f.stage)}${result})`;
  }
  if (e.name === 'PAYLOAD_RESOURCE') {
    const left = f.remaining_count === 0xffffffff ? 'unknown' : f.remaining_count;
    return `PAYLOAD_RESOURCE(function ${f.function_id}, ${String(f.resource_state).replace('PAYLOAD_RESOURCE_STATE_', '')}, remaining=${left}, replenishment=${f.replenishment_epoch})`;
  }
  if (e.name === 'STATUSTEXT') return `STATUSTEXT(${f.text})`;
  if (e.name === 'FILE_TRANSFER_PROTOCOL') return `FTP ${describe(f.payload)}`;
  if (e.name === 'COMPONENT_METADATA') return `COMPONENT_METADATA(${f.uri})`;
  if (e.name === 'PAYLOAD_STATE') return `PAYLOAD_STATE(function ${f.function_id}, ${short(f.activation_state)}, ${short(f.change_source)})`;
  if (e.name.startsWith('Connector Fault')) return `${e.name}${f.direction ? ` (${f.direction})` : ''}${f.message ? ` ${f.message}` : ''}`;
  return e.name;
}

function render() {
  linkSelect.value = String(linkAt(playhead));
  $('time').textContent = `${(playhead / 1000).toFixed(3)} s of ${(result.endMs / 1000).toFixed(1)} s virtual time`;
  landedSelect.value = landedStateAt(project, scenario, playhead) ?? 'MAV_LANDED_STATE_UNDEFINED';
  const shown = result.log.slice(0, visible());

  // Sequence diagram: one column per party, one row per message.
  const COL = 380, ROW = 30, TOP = 40, LEFT = 70;
  const x = new Map(result.parties.map((p, i) => [p.id, LEFT + COL / 2 + i * COL]));
  // A collapsed transfer is one row, at its first frame, counting the frames received so far.
  const rows = shown.flatMap((e, i): { e: LogEntry; i: number; transfer?: number }[] => {
    if (e.transfer === undefined || expanded.has(e.transfer)) return [{ e, i }];
    return shown.findIndex((x) => x.transfer === e.transfer) === i ? [{ e, i, transfer: e.transfer }] : [];
  });
  const height = TOP + Math.max(rows.length, 1) * ROW + 10;
  // Rows are in order of receipt, labelled with the time of receipt.
  const diagram = svg('svg', { width: LEFT + COL * result.parties.length, height, role: 'list', 'aria-label': 'Messages, in order of receipt' });
  for (const p of result.parties) {
    diagram.append(svg('text', { x: x.get(p.id)!, y: 20, 'text-anchor': 'middle', 'font-weight': 'bold' }, p.name === p.role ? p.name : `${p.name} (${p.role})`));
    diagram.append(svg('line', { x1: x.get(p.id)!, y1: 28, x2: x.get(p.id)!, y2: height, stroke: '#999', 'stroke-dasharray': '4 4' }));
  }
  const middle = LEFT + (COL * result.parties.length - LEFT) / 2;
  rows.forEach(({ e, i, transfer }, r) => {
    const y = TOP + r * ROW + ROW / 2;
    // A fault with no single party is a note across the diagram; one that has a party is a note over its column.
    const isNote = !e.to.length;
    const [x1, x2] = isNote ? [x.get(e.from) ?? middle, x.get(e.from) ?? middle] : [x.get(e.from)!, x.get(e.to[0])!];
    const t = e.transfer;
    const first = t !== undefined && shown.findIndex((x) => x.transfer === t) === i;
    let label = `${first ? '▾ ' : ''}${e.lost ? `${summary(e)} ✗ lost (${e.lost})` : summary(e)}`;
    if (transfer !== undefined) {
      const frames = shown.filter((x) => x.transfer === t);
      const { path, bytes, bitsPerSecond, startMs } = result.transfers[transfer];
      label = `▸ MAVLink FTP ${path}: ${bytes} bytes, ${frames.length} frames, ${((frames.at(-1)!.receivedMs - startMs) / 1000).toFixed(2)} s at ${bitsPerSecond} bit/s`;
    }
    const isSelected = i === selected || (transfer !== undefined && shown[selected]?.transfer === transfer);
    const row = svg('g', { role: 'listitem', tabindex: 0, ...(first && { 'aria-expanded': String(transfer === undefined) }), class: `${isSelected ? 'row selected' : 'row'}${e.lost ? ' lost' : ''}${isNote ? ' note' : ''}`, 'aria-label': `${e.lost ? 'lost' : 'received'} ${(e.receivedMs / 1000).toFixed(3)} s, ${e.from}${isNote ? '' : ` to ${e.to.join(', ')}`}: ${label}` });
    row.append(
      svg('rect', { x: 0, y: y - ROW / 2, width: '100%', height: ROW, class: 'hit' }),
      svg('text', { x: 4, y: y + 4, class: 'time' }, `${(e.receivedMs / 1000).toFixed(3)} s`),
      ...(isNote ? [] : [svg('line', {
        x1, y1: y + 6, x2: e.lost ? (x1 + x2) / 2 : x2 + (x2 > x1 ? -6 : 6), y2: y + 6, stroke: 'currentColor',
        ...(e.frame.length ? {} : { 'stroke-dasharray': '2 3' }), // no frame: the Device interface
        ...(e.lost ? {} : { 'marker-end': 'url(#arrow)' }),
      })]),
      svg('text', { x: (x1 + x2) / 2, y: y + 1, 'text-anchor': 'middle' }, label),
      // The arrow points at the first receiver; every other party on the shared Connector receives the frame too.
      ...(e.lost ? [] : e.to.slice(1)).map((id) => svg('circle', { cx: x.get(id)!, cy: y + 6, r: 3.5, class: 'heard' })),
    );
    const choose = () => {
      if (first) expanded.has(t!) ? expanded.delete(t!) : expanded.add(t!);
      selected = i;
      render();
    };
    row.addEventListener('click', choose);
    row.addEventListener('keydown', (k) => { if ((k as KeyboardEvent).key === 'Enter') choose(); });
    diagram.append(row);
  });
  const defs = svg('defs', {});
  const marker = svg('marker', { id: 'arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 8, markerHeight: 8, orient: 'auto-start-reverse' });
  marker.append(svg('path', { d: 'M0,0 L10,5 L0,10 z', fill: 'currentColor' }));
  defs.append(marker);
  diagram.prepend(defs);
  $('diagram').replaceChildren(diagram);

  // Checkpoints, marked met once the playhead has passed the message that met them.
  $('checkpoints').replaceChildren(...checks.map((c) => {
    const passed = c.met && c.at! < shown.length;
    return el('li', { className: passed ? 'met' : c.met ? '' : 'missed' }, `${passed ? '✓ ' : c.met ? '… ' : '✗ '}${c.label}`);
  }));
  $('checkpoints-section').hidden = !checks.length;

  renderBeliefs(shown.at(-1)?.beliefs ?? {});

  // Message detail.
  const e = shown[selected];
  if (!e) return $('detail').replaceChildren(el('p', { textContent: 'Step or click a message to see its fields, bytes and rule.' }));
  const table = el('table');
  table.append(el('tr', {}, el('th', { textContent: 'Field' }), el('th', { textContent: 'Value' })));
  for (const [k, v] of Object.entries(e.fields)) table.append(el('tr', {}, el('td', {}, el('code', { textContent: k })), el('td', {}, el('code', { textContent: String(v) }))));
  $('detail').replaceChildren(
    el('h3', { textContent: e.to.length ? `${e.name}: ${e.from} → ${e.to.join(', ')}` : e.name }),
    el('p', { textContent: e.lost ? `Sent at ${(e.sentMs / 1000).toFixed(3)} s, and lost on the Connector: ${e.lost}.` : `Sent at ${(e.sentMs / 1000).toFixed(3)} s, received at ${(e.receivedMs / 1000).toFixed(3)} s.` }),
    el('p', {}, 'Rule: ', e.rule.text, ' ', el('a', { href: e.rule.href, textContent: 'Read the rule' })),
    ...(e.rule.reading ? [el('div', { role: 'note' }, el('strong', { textContent: 'Simulator’s reading. ' }), e.rule.reading)] : []),
    el('h4', { textContent: 'Decoded fields' }), table,
    ...(e.frame.length ? [
      el('h4', { textContent: `Frame bytes (${e.frame.length}, MAVLink 2, unsigned)` }),
      el('code', { textContent: e.frame.map((b) => b.toString(16).padStart(2, '0')).join(' ') }),
    ] : [el('p', { textContent: 'No MAVLink frame: this happens off the Connector.' })]),
    el('h4', { textContent: 'Each Client’s belief after this message' }),
    el('pre', { textContent: JSON.stringify(e.beliefs, null, 2) }),
  );
}

// What each Client believes about each Function, beside the requests it can make.
const VERBS: Record<string, [string, string]> = {
  ARM: ['PAYLOAD_OPERATION_ARM', 'Arm'], DISARM: ['PAYLOAD_OPERATION_DISARM', 'Disarm'],
  ACTIVATE: ['PAYLOAD_OPERATION_ACTIVATE', 'Activate'], DEACTIVATE: ['PAYLOAD_OPERATION_DEACTIVATE', 'Deactivate'],
  RESET: ['PAYLOAD_OPERATION_RESET', 'Reset'], SELF_TEST: ['PAYLOAD_OPERATION_RUN_SELF_TEST', 'Run self-test'],
};
const FLAGS_RULE = 'https://mavlink-m.dronecode.org/en/messages/military.html#PAYLOAD_CAPABILITY_FLAGS';
function renderBeliefs(beliefs: Record<string, any>) {
  const sections = result.parties.filter((p) => p.role === 'Client').map((c) => {
    const managers = Object.entries(beliefs[c.id] ?? {}) as [string, ManagerBelief][];
    const body: Node[] = [el('h3', { textContent: c.name })];
    if (!managers.some(([, m]) => Object.keys(m.functions).length)) body.push(el('p', { textContent: 'No function discovered yet.' }));
    for (const [key, m] of managers) {
      body.push(el('p', {}, `Time basis for manager ${key}: `, el('span', { className: `fresh ${m.time === 'no usable basis' ? 'missing' : 'current'}` }, m.time),
        m.time === 'no usable basis' ? '. Its reports are of unknown age, and only a stop can be stamped.' : ''));
      if (m.noReturnPath) {
        // The Client tells its operator and offers each stop; only the operator's choice sends one.
        body.push(el('div', { role: 'note' },
          el('strong', { textContent: `Nothing has come back from manager ${key} for ${(m.noReturnPath.silentForMs / 1000).toFixed(1)} s. ` }),
          m.noReturnPath.offers.length ? 'Last reported not safe; choose whether to stop each: ' : 'No function was last reported not safe.',
          ...m.noReturnPath.offers.map((o) => {
            const [payloadId, functionId] = o.function.split('/').map(Number);
            return el('button', { type: 'button', textContent: `${o.operation === 'DISARM' ? 'Disarm' : 'Deactivate'} function ${o.function} (instance ${o.instanceEpoch})`, onclick: () => operate({ client: c.id, operation: `PAYLOAD_OPERATION_${o.operation}`, payloadId, functionId }) });
          })));
      }
      for (const [payloadId, epoch] of Object.entries(m.pendingEpochs ?? {})) {
        body.push(el('p', { className: 'kept', textContent: `Payload ${payloadId}: an instance change (epoch ${epoch}) is being confirmed.` }));
      }
      const limited = m.manifest === 'unsupported';
      if (limited) body.push(el('p', { className: 'kept' }, `It does not support the definition manifest of manager ${key}: it reads only each function’s identity, labels, stop flags and activation state, and can send only a generic stop of a function without PROTECTIVE. `, el('a', { href: 'https://mavlink-m.dronecode.org/en/services/payload_metadata.html#versions', textContent: 'Read the rule' })));
      for (const [fk, f] of Object.entries(m.functions)) {
        const s = f.state as any;
        const state = s.freshness === 'missing' ? 'No report' : `${s.activationState}`;
        const kept = s.keptInView ? el('p', { className: 'kept' }, `Kept in view: ${s.keptInView.activationState}, not current (${s.keptInView.freshness})`) : '';
        // PAYLOAD_RESOURCE is its own observation, with its own freshness; only a current report shows a unit as available.
        const u = f.resource;
        const units = !u ? '' : u.freshness === 'missing' ? el('p', { textContent: 'Units: no report' })
          : el('p', {}, `Units: ${u.remaining} of ${u.capacity} left, ${u.resourceState}, replenishment ${u.replenishmentEpoch} `,
            el('span', { className: `fresh ${u.freshness.replace(' ', '-')}` }, u.freshness),
            u.resourceState === 'AVAILABLE' && !u.available ? ' · not known to be available now' : '');
        const [payloadId, functionId] = fk.split('/').map(Number);
        // A disarm or deactivate of a protective function removes a protection: it is not a stop.
        const removes = (op: string) => f.capabilityFlags.includes('PAYLOAD_CAPABILITY_FLAGS_PROTECTIVE') && /_(DISARM|DEACTIVATE)$/.test(op);
        // Without a supported manifest a Client sends only stops, so never the disarm or deactivate of a protective function, and no query.
        const offered = limited && f.capabilityFlags.includes('PROTECTIVE') ? [] : f.capabilityFlags.split(' | ');
        const buttons = offered.map((flag) => VERBS[flag.replace('PAYLOAD_CAPABILITY_FLAGS_', '')]).filter(Boolean)
          .map(([op, verb]) => el('button', { type: 'button', textContent: removes(op) ? `${verb} (removes a protection, not a stop)` : verb, onclick: () => operate({ client: c.id, operation: op, payloadId, functionId }) }));
        const stream = (intervalUs?: number) => () => operate({ client: c.id, command: intervalUs === undefined
          ? { name: 'MAV_CMD_REQUEST_MESSAGE', message: 'PAYLOAD_STATE', payloadId, functionId }
          : { name: 'MAV_CMD_SET_MESSAGE_INTERVAL', message: 'PAYLOAD_STATE', intervalUs, payloadId, functionId } });
        if (!limited) buttons.push(
          el('button', { type: 'button', textContent: 'Query state', onclick: stream() }),
          el('button', { type: 'button', textContent: 'Stream state every 1 s', onclick: stream(1000000) }),
          el('button', { type: 'button', textContent: 'Stream state every 100 ms', onclick: stream(100000) }),
          el('button', { type: 'button', textContent: 'Remove the stream', onclick: stream(-1) }),
        );
        // How a protective or self-activating function is shown, from its state and the vehicle's landed state.
        const flagged = [
          ...(s.attention && s.attention !== 'none' ? [el('p', { className: 'attention' }, `Needs attention: ${s.attention}`)] : []),
          ...(s.caution && s.caution !== 'none' ? [el('p', { className: 'caution' }, `Caution: ${s.caution}`)] : []),
          ...(s.mayActivate ? [el('p', {}, 'Able to activate without a request')] : []),
        ];
        if (flagged.length) flagged.at(-1)!.append(' ', el('a', { href: FLAGS_RULE, textContent: 'Read the rule' }));
        body.push(el('div', { className: 'function' },
          el('h4', { textContent: `${f.payloadLabel}: ${f.functionLabel} (manager ${key}, function ${fk})` }),
          el('p', {}, el('strong', { textContent: state }), ' ', el('span', { className: `fresh ${s.freshness.replace(' ', '-')}` }, s.freshness),
            ...(!s.availability ? [] : [` · ${s.availability}, ${s.health} · changed by ${s.changeSource}${s.changeRequester === 'none' ? '' : ` ${s.changeRequester}`}`])),
          kept, ...flagged,
          units,
          el('div', { className: 'controls' }, ...buttons),
        ));
      }
      const requests = Object.entries(m.requests);
      if (requests.length || m.withheld) {
        const list = el('ul', { className: 'requests' });
        for (const w of m.withheld ?? []) list.append(el('li', { textContent: `Not sent: ${w}. Without a supported manifest it sends only a generic stop.` }));
        for (const [id, r] of requests) list.append(el('li', { textContent: `Request ${id}: ${r.operation} function ${r.function}: ${r.stage}${r.result === 'UNKNOWN' ? '' : `, ${r.result}`}${r.preempting ? ` (preempted by ${r.preempting})` : ''}` }));
        body.push(el('h4', { textContent: 'Its requests' }), list);
      }
    }
    return el('section', {}, ...body);
  });
  $('beliefs').replaceChildren(...sections);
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
  else if (linked) status('The link’s Project could not be opened:', linked.errors);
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
  $('play').onclick = () => setPlaying(!playing);
  $('step').onclick = () => { setPlaying(false); step(); };
  $('restart').onclick = () => { playhead = 0; selected = -1; setPlaying(false); render(); };
  scenarioSelect.title = 'Built-in Scenarios replay the specification’s sequences';
  await openFirst();
} catch (e) {
  $('detail').textContent = `The simulator failed: ${e}`;
}
