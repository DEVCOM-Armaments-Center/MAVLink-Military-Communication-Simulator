// The detail area's content for a message: fields first, then the rule behind it on demand.
import type { LogEntry } from './engine.ts';
import type { Project } from './project.ts';
import type { Rule } from './rules.ts';
import { el } from './dom.ts';
import { defined, eventsMetadata, unpackArgs } from './events.ts';
import { decode } from './ftp.ts';
import { ROUTER } from './router.ts';
import { row, rowText } from './view.ts';

/** A reading without its old or new prefix, which the label in front of it replaces. */
export const unprefixed = (t: string) => t.replace(/^(?:The simulator’s (?:reading|choice)[^:]*|Simulator interpretation): (.)/, (_, c: string) => c.toUpperCase());

export const secs = (ms: number) => `${(ms / 1000).toFixed(3)} s`;

/** The rule behind a message or requirement, with the simulator's reading where it has one. */
export const ruleBlock = (r: Rule) => [
  el('p', {}, r.text, ' ', el('a', { href: r.href, textContent: 'Read the rule' })),
  ...(r.reading ? [el('p', { className: 'reading' }, el('strong', { textContent: 'Simulator interpretation: ' }), unprefixed(r.reading))] : []),
];

const openParts = new Set<string>(); // the detail area's collapsed parts the visitor has opened
/** A collapsible part of the detail area; it stays open across messages once the visitor opens it. */
export const part = (title: string, ...body: Node[]) => {
  const d = el('details', { open: openParts.has(title) }, el('summary', { textContent: title }), ...body);
  d.ontoggle = () => (d.open ? openParts.add(title) : openParts.delete(title));
  return d;
};

/** An enum name may break after each underscore, and nowhere else inside a word: PAYLOAD_OPERATION_ / STAGE_COMPLETED. */
const breakable = (v: string) => v.split(/(?<=_)/).flatMap((part, i) => (i ? [el('wbr'), part] : [part]));
const fieldTable = (head: [string, string], rows: [string, string][], look: string[] = []) => el('table', { className: 'fields' },
  el('tr', {}, el('th', { textContent: head[0] }), el('th', { textContent: head[1] })),
  ...rows.map(([k, v]) => el('tr', { className: look.includes(k) ? 'look' : '' }, el('td', {}, el('code', { textContent: k })), el('td', {}, el('code', {}, ...breakable(v))))));

export interface MessageContext {
  project: Project;
  /** A party's display name, by id. */
  name(id: string): string;
  /** The firmware preset the run's Router was taken from, if any. */
  routerPreset?: { name: string; provenance: string };
  /** A Lesson's "Look at" fields, highlighted. */
  lookAt?: string[];
}

/** The detail area for a message: everything a diagram row leaves out. */
export function messageDetail(e: LogEntry, { project, name, routerPreset, lookAt = [] }: MessageContext) {
  const fields = Object.entries(e.fields).flatMap(([k, v]): [string, string][] =>
    e.name === 'FILE_TRANSFER_PROTOCOL' && k === 'payload' ? decode(String(v)).map(([f, x]) => [`payload.${f}`, x]) : [[k, String(v)]]);
  return [
    el('h3', { textContent: rowText(row(e)) }),
    el('dl', { className: 'facts' },
      el('dt', { textContent: 'From' }), el('dd', { textContent: name(e.from) }),
      ...(e.to.length ? [el('dt', { textContent: 'To' }), el('dd', { textContent: e.to.map(name).join(', ') })] : []),
      el('dt', { textContent: 'Sent' }), el('dd', { textContent: secs(e.sentMs) }),
      ...(e.lost ? [el('dt', { textContent: e.from === ROUTER ? 'Not forwarded' : 'Lost' }), el('dd', { className: 'attention', textContent: e.lost })]
        : [el('dt', { textContent: 'Received' }), el('dd', { textContent: secs(e.receivedMs) })]),
    ),
    el('h4', { textContent: 'Decoded fields' }),
    ...(lookAt.length ? [el('p', { className: 'small' }, el('strong', { textContent: 'Look at: ' }), lookAt.join(', '))] : []),
    // The "Look at" fields first, so that they are never below the fold.
    fieldTable(['Field', 'Value'], [...fields.filter(([k]) => lookAt.includes(k)), ...fields.filter(([k]) => !lookAt.includes(k))], lookAt),
    ...eventArguments(e, project),
    part('Why: the rule', ...ruleBlock(e.rule),
      // How a firmware preset's behaviour is known, beside each message its Router forwards or drops.
      ...(e.from === ROUTER && routerPreset ? [el('p', { className: 'reading' }, el('strong', { textContent: `${routerPreset.name}. ` }), routerPreset.provenance)] : [])),
    e.frame.length
      ? part(`Frame bytes (${e.frame.length}, MAVLink 2, unsigned)`, el('pre', { textContent: e.frame.map((b) => b.toString(16).padStart(2, '0')).join(' ') }))
      : el('p', { className: 'small muted', textContent: 'This event has no MAVLink frame. It occurs outside the Connector.' }),
    part('The data of each Client after this message', el('pre', { textContent: JSON.stringify(e.beliefs, null, 2) })),
  ];
}

/** An EVENT's arguments, named and typed as its sender's events metadata defines them. */
function eventArguments(e: LogEntry, project: Project): Node[] {
  const m = e.name === 'EVENT' && project.payloadManagers.find((d) => d.id === e.from);
  const def = m && defined(eventsMetadata(m.componentId, m.payloads), e.fields.id as number);
  if (!def) return [];
  const bytes = String(e.fields.arguments).match(/../g)!.map((h) => parseInt(h, 16));
  const values = unpackArgs(def.arguments, bytes);
  return [el('h4', { textContent: `Arguments of ${def.name}, as the events metadata defines them` }),
    fieldTable(['Argument', 'Value'], def.arguments.map((a) => [`${a.type} ${a.name}`, String(values[a.name])]))];
}
