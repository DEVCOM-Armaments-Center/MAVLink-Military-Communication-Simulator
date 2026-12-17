import { commit, pins, version } from '../release/mavlink-m-0.0.0-manifest.json';
import { check } from './checkpoints.ts';
import { type LogEntry, type Result, run } from './engine.ts';
import { mavlinkReady } from './mavlink.ts';
import type { ManagerBelief } from './client.ts';
import type { Project, Scenario } from './project.ts';

const $ = (id: string) => document.getElementById(id)!;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (string | Node)[]): HTMLElementTagNameMap[K] => {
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
for (const [key, p] of examples) exampleSelect.append(el('option', { value: key, textContent: p.name }));

let project: Project; // the Example, with the visitor's changes to its Clients
let scenario: Scenario;
let result: Result;
let checks: ReturnType<typeof check> = [];
let playhead = 0; // virtual ms
let selected = -1;
let playing = false;

function load() {
  const options = [...scenarios.filter((s) => s.example === exampleSelect.value), FREE_RUN];
  scenarioSelect.replaceChildren(...options.map((s, i) => el('option', { value: String(i), textContent: s.name })));
  // Choosing a Scenario starts from the Example as shipped.
  const choose = (s: Scenario) => {
    project = structuredClone(examples.get(exampleSelect.value)!);
    renderClients();
    start(s);
  };
  scenarioSelect.onchange = () => choose(options[+scenarioSelect.value]);
  choose(options[0]);
}

// shortcut: only Clients can be added and set here; ticket 05 brings the Project editor.
function renderClients() {
  /** The run is replayed with the changed Clients, from the playhead. */
  const replay = () => start({ ...scenario, checkpoints: [] }, playhead); // the specification's checkpoints no longer describe this run
  const rows = project.clients.map((c) => {
    const none = 'none: frozen fields and generic stops only';
    const support = el('select', { onchange: (e) => { c.dialectSupport = (e.target as HTMLSelectElement).value as 'full' | 'none'; replay(); } },
      el('option', { value: 'full', textContent: 'full' }), el('option', { value: 'none', textContent: none, selected: c.dialectSupport === 'none' }));
    const label = el('label', {}, `${c.name}, MAVLink identity ${c.systemId}/${c.componentId}. Dialect support `, support);
    return el('li', {}, label);
  });
  const add = el('button', { type: 'button', textContent: 'Add a Client', onclick: () => {
    const n = project.clients.length + 1;
    // Each Client needs its own identity: the highest free system ID, as component 190.
    const systemId = Array.from({ length: 255 }, (_, i) => 255 - i).find((id) => !project.clients.some((c) => c.systemId === id && c.componentId === 190));
    if (!systemId) return;
    project.clients.push({ id: `client-${n}`, name: `Client ${n}`, systemId, componentId: 190 });
    renderClients();
    replay();
  } });
  $('clients').replaceChildren(el('ul', {}, ...rows), add);
}

function start(s: Scenario, at = 0) {
  scenario = s;
  result = run(project, scenario);
  checks = check(result, scenario.checkpoints);
  $('scenario-about').replaceChildren(
    ...(scenario.description ? [scenario.description, ' '] : []),
    ...(scenario.rule ? [el('a', { href: scenario.rule, textContent: 'Specification sequence' })] : []),
  );
  playhead = at;
  selected = visible() - 1;
  setPlaying(false);
  render();
}

/** The visitor acts as a Client's operator: the run is replayed with that request added at the playhead. */
function operate(client: string, payloadId: number, functionId: number, operation: string) {
  const atMs = Math.round(playhead);
  const wasPlaying = playing;
  start({
    ...scenario,
    name: `${scenario.name.replace(/ \(your requests\)$/, '')} (your requests)`,
    untilMs: Math.max(scenario.untilMs, atMs + 15000),
    actions: [...(scenario.actions ?? []), { atMs, client, operation, payloadId, functionId }],
    checkpoints: [], // the specification's checkpoints no longer describe this run
  }, atMs);
  setPlaying(wasPlaying);
}

const visible = () => result.log.filter((e) => e.receivedMs <= playhead).length;

function step() {
  const next = result.log[visible()];
  if (!next) return setPlaying(false);
  playhead = next.receivedMs;
  selected = visible() - 1;
  render();
}

function setPlaying(on: boolean) {
  playing = on && playhead < result.endMs;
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
  if (e.name === 'PAYLOAD_OPERATION_REQUEST') return `PAYLOAD_OPERATION_REQUEST(request=${f.request_id}, ${short(f.operation)}, function ${f.function_id})`;
  if (e.name === 'PAYLOAD_OPERATION_STATUS') {
    const result = f.result === 'PAYLOAD_OPERATION_RESULT_UNKNOWN' ? '' : `, ${short(f.result)}`;
    return `PAYLOAD_OPERATION_STATUS(request=${f.request_id}, ${short(f.stage)}${result})`;
  }
  if (e.name === 'PAYLOAD_STATE') return `PAYLOAD_STATE(function ${f.function_id}, ${short(f.activation_state)}, ${short(f.change_source)})`;
  return e.name;
}

function render() {
  $('time').textContent = `${(playhead / 1000).toFixed(3)} s of ${(result.endMs / 1000).toFixed(1)} s virtual time`;
  const shown = result.log.slice(0, visible());

  // Sequence diagram: one column per party, one row per message.
  const COL = 380, ROW = 30, TOP = 40, LEFT = 70;
  const x = new Map(result.parties.map((p, i) => [p.id, LEFT + COL / 2 + i * COL]));
  const height = TOP + Math.max(shown.length, 1) * ROW + 10;
  // Rows are in order of receipt, labelled with the time of receipt.
  const diagram = svg('svg', { width: LEFT + COL * result.parties.length, height, role: 'list', 'aria-label': 'Messages, in order of receipt' });
  for (const p of result.parties) {
    diagram.append(svg('text', { x: x.get(p.id)!, y: 20, 'text-anchor': 'middle', 'font-weight': 'bold' }, p.name === p.role ? p.name : `${p.name} (${p.role})`));
    diagram.append(svg('line', { x1: x.get(p.id)!, y1: 28, x2: x.get(p.id)!, y2: height, stroke: '#999', 'stroke-dasharray': '4 4' }));
  }
  shown.forEach((e, i) => {
    const y = TOP + i * ROW + ROW / 2;
    const [x1, x2] = [x.get(e.from)!, x.get(e.to[0])!];
    const row = svg('g', { role: 'listitem', tabindex: 0, class: i === selected ? 'row selected' : 'row', 'aria-label': `received ${(e.receivedMs / 1000).toFixed(3)} s, ${e.from} to ${e.to.join(', ')}: ${summary(e)}` });
    row.append(
      svg('rect', { x: 0, y: y - ROW / 2, width: '100%', height: ROW, class: 'hit' }),
      svg('text', { x: 4, y: y + 4, class: 'time' }, `${(e.receivedMs / 1000).toFixed(3)} s`),
      svg('line', { x1, y1: y + 6, x2: x2 + (x2 > x1 ? -6 : 6), y2: y + 6, stroke: 'currentColor', 'marker-end': 'url(#arrow)' }),
      svg('text', { x: (x1 + x2) / 2, y: y + 1, 'text-anchor': 'middle' }, summary(e)),
      // The arrow points at the first receiver; every other party on the shared Connector receives the frame too.
      ...e.to.slice(1).map((id) => svg('circle', { cx: x.get(id)!, cy: y + 6, r: 3.5, class: 'heard' })),
    );
    row.addEventListener('click', () => { selected = i; render(); });
    row.addEventListener('keydown', (k) => { if ((k as KeyboardEvent).key === 'Enter') { selected = i; render(); } });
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
    el('h3', { textContent: `${e.name}: ${e.from} → ${e.to.join(', ')}` }),
    el('p', { textContent: `Sent at ${(e.sentMs / 1000).toFixed(3)} s, received at ${(e.receivedMs / 1000).toFixed(3)} s.` }),
    el('p', {}, 'Rule: ', e.rule.text, ' ', el('a', { href: e.rule.href, textContent: 'Read the rule' })),
    ...(e.rule.reading ? [el('div', { role: 'note' }, el('strong', { textContent: 'Simulator’s reading. ' }), e.rule.reading)] : []),
    el('h4', { textContent: 'Decoded fields' }), table,
    el('h4', { textContent: `Frame bytes (${e.frame.length}, MAVLink 2, unsigned)` }),
    el('code', { textContent: e.frame.map((b) => b.toString(16).padStart(2, '0')).join(' ') }),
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
function renderBeliefs(beliefs: Record<string, any>) {
  const sections = result.parties.filter((p) => p.role === 'Client').map((c) => {
    const managers = Object.entries(beliefs[c.id] ?? {}) as [string, ManagerBelief][];
    const body: Node[] = [el('h3', { textContent: c.name })];
    if (!managers.some(([, m]) => Object.keys(m.functions).length)) body.push(el('p', { textContent: 'No function discovered yet.' }));
    for (const [key, m] of managers) {
      const limited = m.manifest === 'unsupported';
      if (limited) body.push(el('p', { className: 'kept' }, `It does not support the definition manifest of manager ${key}: it reads only each function’s identity, labels, stop flags and activation state, and can send only a generic stop of a function without PROTECTIVE. `, el('a', { href: 'https://mavlink-m.dronecode.org/en/services/payload_metadata.html#versions', textContent: 'Read the rule' })));
      for (const [fk, f] of Object.entries(m.functions)) {
        const s = f.state as any;
        const state = s.freshness === 'missing' ? 'No report' : `${s.activationState}`;
        const kept = s.keptInView ? el('p', { className: 'kept' }, `Kept in view: ${s.keptInView.activationState}, not current (${s.keptInView.freshness})`) : '';
        const [payloadId, functionId] = fk.split('/').map(Number);
        const offered = limited && f.capabilityFlags.includes('PROTECTIVE') ? [] : f.capabilityFlags.split(' | ');
        const buttons = offered.map((flag) => VERBS[flag.replace('PAYLOAD_CAPABILITY_FLAGS_', '')]).filter(Boolean)
          .map(([op, verb]) => el('button', { type: 'button', textContent: verb, onclick: () => operate(c.id, payloadId, functionId, op) }));
        body.push(el('div', { className: 'function' },
          el('h4', { textContent: `${f.payloadLabel}: ${f.functionLabel} (manager ${key}, function ${fk})` }),
          el('p', {}, el('strong', { textContent: state }), ' ', el('span', { className: `fresh ${s.freshness.replace(' ', '-')}` }, s.freshness),
            ...(!s.availability ? [] : [` · ${s.availability}, ${s.health} · changed by ${s.changeSource}${s.changeRequester === 'none' ? '' : ` ${s.changeRequester}`}`])),
          kept,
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

try {
  await mavlinkReady();
  exampleSelect.onchange = load;
  $('play').onclick = () => setPlaying(!playing);
  $('step').onclick = () => { setPlaying(false); step(); };
  $('restart').onclick = () => { playhead = 0; selected = -1; setPlaying(false); render(); };
  scenarioSelect.title = 'Built-in Scenarios replay the specification’s sequences';
  load();
} catch (e) {
  $('detail').textContent = `The simulator failed: ${e}`;
}
