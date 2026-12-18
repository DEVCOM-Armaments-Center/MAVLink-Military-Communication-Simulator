// The sequence diagram: one lane per party, one row per message, in order of receipt. Lanes are
// spread evenly across the pane, never sized from label text; a label that does not fit is cut
// with an ellipsis, and the whole text stays in the row's accessible name and in Detail.
import type { LogEntry, Result } from './engine.ts';
import { el, svg } from './dom.ts';
import { ROUTER } from './router.ts';
import { type Row, row, rowText } from './view.ts';

const ROW = 30;
const TOP = 6;
const LINE = 14; // one line of the header
const PAD = 6;

/** Where each lane sits in a diagram `width` wide with `n` parties: equal cells after the time column. */
export function lanes(width: number, n: number) {
  const time = n >= 4 ? 40 : 48;
  const cell = (width - time) / Math.max(n, 1);
  return { time, cell, x: Array.from({ length: n }, (_, i) => time + cell * (i + 0.5)) };
}

/** `text` cut to fit `max` pixels by `measure`, with an ellipsis when cut. */
export function fit(text: string, max: number, measure: (t: string) => number): string {
  if (measure(text) <= max) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(`${text.slice(0, mid)}…`) <= max) lo = mid;
    else hi = mid - 1;
  }
  return lo ? `${text.slice(0, lo).trimEnd()}…` : '';
}

/** `text` on one line of `max` pixels, else on two, broken between words; a line that still does not fit is cut. */
export function wrap(text: string, max: number, measure: (t: string) => number): string[] {
  const words = text.split(' ');
  if (measure(text) <= max || words.length < 2) return [fit(text, max, measure)];
  let n = words.length - 1;
  while (n > 1 && measure(words.slice(0, n).join(' ')) > max) n--;
  return [fit(words.slice(0, n).join(' '), max, measure), fit(words.slice(n).join(' '), max, measure)];
}

/** The side each party is on: the Clients, the vehicle, or one Payload Manager with its own Device (keyed by the manager's id). */
export const side = ({ id, role }: Result['parties'][number]) =>
  role === 'Client' ? 'Clients' : role === 'Router' || role === 'System Manager' ? 'Vehicle' : role === 'Device' ? id.slice(0, -'-device'.length) : id;

let canvas: CanvasRenderingContext2D | null = null;
const width = (font: string) => (t: string) => {
  canvas ??= document.createElement('canvas').getContext('2d')!;
  canvas.font = font;
  return canvas.measureText(t).width;
};
const SANS = "'IBM Plex Sans', system-ui, sans-serif"; // as --sans in tokens.css
const plain = width(`13px ${SANS}`);
const strong = width(`600 12px ${SANS}`);
const small = width(`11px ${SANS}`);

export interface DiagramInput {
  shown: LogEntry[];
  result: Pick<Result, 'parties' | 'transfers'>;
  /** The selected message's index in `shown`; none while an item other than a message is pinned. */
  selected: number;
  /** MAVLink FTP transfers shown frame by frame; the others are one row each. */
  expanded: Set<number>;
  /** The visitor chose a row: message `i`, and the transfer it heads, if it is a group's header. */
  choose(i: number, group?: number): void;
  /** The text for an empty diagram. */
  empty: (string | Node)[];
}

/** A party's display name; a Connector Fault's note comes from the Connector itself, which is no party. */
export const partyName = (result: Pick<Result, 'parties'>, id: string) => result.parties.find((p) => p.id === id)?.name ?? (id === 'connector' ? 'Connector' : id);

const secs = (ms: number) => `${(ms / 1000).toFixed(3)} s`;

export function renderDiagram(box: HTMLElement, { shown, result, selected, expanded, choose, empty }: DiagramInput) {
  if (!shown.length) return box.replaceChildren(el('div', { className: 'empty' }, ...empty));
  const name = (id: string) => partyName(result, id);
  const arrow = `arrow-${box.id}`; // Learn and Build each draw a diagram: an id once in the page, so that a hidden one never hides the other's arrowheads
  // A MAVLink FTP transfer is a header row at its first frame; expanded, its frames follow it, marked as its own.
  type Line = { e: LogEntry; i: number; r: Row; group?: number; framed?: boolean };
  const first = (e: LogEntry, i: number) => e.transfer !== undefined && shown.findIndex((x) => x.transfer === e.transfer) === i;
  const lines: Line[] = shown.flatMap((e, i): Line[] => {
    if (e.transfer === undefined) return [{ e, i, r: row(e) }];
    const open = expanded.has(e.transfer);
    const frame: Line = { e, i, r: row(e), framed: true };
    if (!first(e, i)) return open ? [frame] : [];
    const frames = shown.filter((x) => x.transfer === e.transfer);
    const { path, bytes, bitsPerSecond, startMs } = result.transfers[e.transfer];
    const head: Line = { e, i, group: e.transfer, r: {
      name: `${open ? '▼' : '▶'} MAVLink FTP ${path}`,
      cue: `${bytes} bytes, ${frames.filter((x) => x.from !== ROUTER).length} frames, ${((frames.at(-1)!.receivedMs - startMs) / 1000).toFixed(2)} s at ${bitsPerSecond} bit/s`,
    } };
    return open ? [head, frame] : [head];
  });

  const w = Math.max(box.clientWidth, 320);
  const { time, cell, x: xs } = lanes(w, result.parties.length);
  const x = new Map(result.parties.map((p, i) => [p.id, xs[i]]));
  const height = TOP + lines.length * ROW + 10;
  // The header stays in view as the rows scroll: the sides, then each party's name and MAVLink address.
  const names = result.parties.map((p) => wrap(p.name, cell - 8, strong));
  const lines2 = Math.max(1, ...names.map((n) => n.length));
  const tall = LINE * (2 + lines2) + PAD + 2;
  const head = svg('svg', { width: w, height: tall, class: 'parties', 'aria-hidden': 'true' });
  const diagram = svg('svg', { width: w, height, role: 'list', 'aria-label': 'Messages, in order of receipt' });
  box.style.setProperty('--head', `${tall}px`);
  // The parties of a side are next to each other (engine.ts orders them), so a side spans its first to its last lane.
  const sides = new Map<string, number[]>();
  result.parties.forEach((p, n) => sides.set(side(p), [...(sides.get(side(p)) ?? []), n]));
  for (const [key, members] of sides) {
    const [a, b] = [members[0], members.at(-1)!];
    const [left, right] = [xs[a] - cell / 2 + 4, xs[b] + cell / 2 - 4];
    const label = key === 'Clients' ? (a === b ? 'Client' : 'Clients') : key === 'Vehicle' ? 'Vehicle' : 'Payload side';
    if (a === b && result.parties[a].name === label) continue; // the lane's own name already says it
    head.append(
      svg('text', { x: (left + right) / 2, y: LINE - 3, 'text-anchor': 'middle', class: 'side' }, fit(label, right - left, small)),
      svg('line', { x1: left, y1: LINE + 1, x2: right, y2: LINE + 1, class: 'side' }),
    );
  }
  result.parties.forEach((p, n) => {
    const t = svg('text', { x: xs[n], y: 2 * LINE + 2, 'text-anchor': 'middle', class: 'name' });
    names[n].forEach((line, i) => t.append(svg('tspan', { x: xs[n], dy: i ? LINE : 0 }, line)));
    t.append(svg('title', {}, p.name === p.role ? p.name : `${p.name} (${p.role})`));
    head.append(t);
    if (p.address) head.append(svg('text', { x: xs[n], y: (1 + lines2) * LINE + 17, 'text-anchor': 'middle', class: 'address' }, p.address));
    diagram.append(svg('line', { x1: xs[n], y1: 0, x2: xs[n], y2: height, class: 'lane' }));
  });
  // One tab stop for the list: the selected row, else the newest; arrows move between rows.
  const isSelected = (l: Line) => (l.group !== undefined ? !expanded.has(l.group) && shown[selected]?.transfer === l.group : l.i === selected);
  const chosen = lines.findIndex(isSelected);
  // The message the selected one answers, and the messages that answer it.
  const related = (e: LogEntry, i: number) => selected >= 0 && (i === shown[selected]?.cause || e.cause === selected);
  const stop = chosen >= 0 ? chosen : lines.length - 1;
  lines.forEach((line, n) => {
    const { e, i, r, group, framed } = line;
    const y = TOP + n * ROW + ROW / 2;
    // A fault with no single party is a note across the diagram; one that has a party is a note over its lane.
    const isNote = !e.to.length;
    const [x1, x2] = isNote ? [x.get(e.from), x.get(e.from)] : [x.get(e.from)!, x.get(e.to[0])!];
    // A frame on a shared link reaches every receiver: one arrow to each, so no lane on the way reads as a relay.
    const ends = e.lost ? [(x1! + x2!) / 2] : e.to.map((id) => x.get(id)!);
    const indent = framed ? 12 : 0;
    const start = (isNote ? (x1 === undefined ? time : x1 - cell / 2) : Math.min(x1!, x2!)) + PAD + indent;
    const full = rowText(r);
    const cut = fit(full, w - start - PAD, plain);
    const g = svg('g', {
      role: 'listitem', tabindex: n === stop ? 0 : -1, ...(group !== undefined && { 'aria-expanded': String(expanded.has(group)) }),
      class: `row${isSelected(line) ? ' selected' : related(e, i) ? ' related' : ''}${e.lost ? ' lost' : ''}${r.bad ? ' bad' : ''}${isNote ? ' note' : ''}${framed ? ' framed' : ''}`,
      'aria-label': `${secs(e.receivedMs)}, ${name(e.from)}${isNote ? '' : ` to ${e.to.map(name).join(', ')}`}: ${full}`,
    });
    const label = svg('text', { x: start, y: y + 1 }, cut.slice(0, r.name.length));
    if (cut.length > r.name.length) label.append(svg('tspan', { class: 'cue' }, cut.slice(r.name.length)));
    g.append(
      svg('rect', { x: 0, y: y - ROW / 2, width: '100%', height: ROW, class: 'hit' }),
      ...(framed ? [svg('rect', { x: time - 6, y: y - ROW / 2, width: 3, height: ROW, class: 'frame-mark' })] : []),
      svg('text', { x: 4, y: y + 4, class: 'time' }, (e.receivedMs / 1000).toFixed(3)),
      ...(isNote ? [] : ends.map((end) => svg('line', {
        x1: x1!, y1: y + 6, x2: e.lost ? end : end + (end > x1! ? -6 : 6), y2: y + 6, stroke: 'currentColor',
        ...(e.frame.length ? {} : { 'stroke-dasharray': '2 3' }), // no frame: the Device interface
        ...(e.lost ? {} : { 'marker-end': `url(#${arrow})` }),
      }))),
      label,
    );
    if (cut !== full) g.append(svg('title', {}, full));
    g.addEventListener('click', () => choose(i, group));
    g.addEventListener('keydown', (k) => {
      const key = (k as KeyboardEvent).key;
      if (key === 'Enter' || key === ' ') { k.preventDefault(); choose(i, group); }
      const to = { ArrowDown: n + 1, ArrowUp: n - 1, Home: 0, End: lines.length - 1 }[key];
      if (to === undefined) return;
      k.preventDefault();
      const rows = diagram.querySelectorAll<SVGGElement>('.row');
      const next = rows[Math.max(0, Math.min(rows.length - 1, to))];
      for (const r of rows) r.setAttribute('tabindex', r === next ? '0' : '-1');
      next.focus();
    });
    diagram.append(g);
  });
  const defs = svg('defs', {});
  const marker = svg('marker', { id: arrow, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 8, markerHeight: 8, orient: 'auto-start-reverse' });
  marker.append(svg('path', { d: 'M0,0 L10,5 L0,10 z', fill: 'currentColor' }));
  defs.append(marker);
  diagram.prepend(defs);
  const focused = box.contains(document.activeElement) ? [...box.querySelectorAll('.row')].indexOf(document.activeElement as Element) : -1;
  const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - ROW;
  box.replaceChildren(head, diagram);
  if (focused >= 0) {
    const rows = diagram.querySelectorAll<SVGGElement>('.row');
    for (const r of rows) r.setAttribute('tabindex', '-1');
    rows[focused]?.setAttribute('tabindex', '0');
    rows[focused]?.focus({ preventScroll: true });
  }
  if (atEnd) box.scrollTop = box.scrollHeight; // follow the newest message unless the visitor scrolled back
}
