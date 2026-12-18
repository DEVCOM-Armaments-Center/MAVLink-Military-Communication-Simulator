// The About page's generated parts: who implements what, the simulator's readings, and the Router
// presets with their pinned sources. Each comes from the data the simulator runs on, so it cannot drift.
import presets from '../presets.json';
import { CATALOGUE_RULES } from './catalogue.ts';
import { EVENT_RULES } from './events.ts';
import { FTP_RULES } from './ftp.ts';
import { INHIBIT_RULES } from './inhibitions.ts';
import { OBLIGATIONS, type Party, type Topic } from './obligations.ts';
import type { Presets } from './project.ts';
import { type Rule, RULES } from './rules.ts';
import { STREAM_RULES } from './streams.ts';
import { VALIDATION_RULES } from './validation.ts';

const el = (tag: string, props: Record<string, unknown> = {}, ...children: (Node | string)[]) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};
const $ = (id: string) => document.getElementById(id)!;

const PARTIES: [Party, string][] = [['Client', 'Client'], ['Router', 'Router and autopilot'], ['Payload Manager', 'Payload Manager']];
const topics = [...new Set(OBLIGATIONS.map((o) => o.topic))] as Topic[];
const cell = (party: Party, topic: Topic) => el('td', {}, el('ul', {}, ...OBLIGATIONS.filter((o) => o.party === party && o.topic === topic)
  .map((o) => el('li', {}, o.text, ' ', el('a', { href: o.rule.href, textContent: 'Rule' }), ...(o.notSimulated ? [` Not simulated: ${o.notSimulated}`] : [])))));
$('responsibilities').replaceChildren(
  el('thead', {}, el('tr', {}, el('th', { scope: 'col', textContent: 'Topic' }), ...PARTIES.map(([, label]) => el('th', { scope: 'col', textContent: label })))),
  el('tbody', {}, ...topics.map((t) => el('tr', {}, el('th', { scope: 'row', textContent: t }), ...PARTIES.map(([p]) => cell(p, t))))),
);

const rules: Rule[] = [RULES, VALIDATION_RULES, STREAM_RULES, INHIBIT_RULES, CATALOGUE_RULES, EVENT_RULES, FTP_RULES].flatMap((set) => Object.values(set));
const readings = [...new Map(rules.filter((r) => r.reading).map((r) => [r.reading!, r])).values()];
// Each reading folded under the rule it qualifies, so the list stays one line an item.
$('readings').replaceChildren(...readings.map((r) => el('li', {}, el('details', {}, el('summary', { textContent: r.text }), r.reading!, ' ', el('a', { href: r.href, textContent: 'Read the rule' })))));

// Each preset: one short line, and its pinned source folded in a details element.
/** A permalink's short text: file:lines, and the short SHA when it is pinned in another repository than the firmware's. */
const where = (url: string, repository: string) => {
  const [, repo, sha, path, from, to] = url.match(/github\.com\/([^/]+\/[^/]+)\/blob\/([0-9a-f]+)\/(.+)#L(\d+)(?:-L(\d+))?$/)!;
  return `${path.split('/').pop()}:${from}${to ? `-${to}` : ''}${repo === repository ? '' : ` (${repo} ${sha.slice(0, 7)})`}`;
};
$('presets').replaceChildren(...(presets as Presets).routers.flatMap((p) => [
  el('dt', { textContent: p.name }),
  el('dd', {}, p.provenance, ...(p.source ? [el('details', {}, el('summary', { textContent: 'Source' }), el('ul', {},
    el('li', {}, `${p.source.firmware}, commit `, el('a', { href: `https://github.com/${p.source.repository}/commit/${p.source.commit}`, textContent: p.source.commit.slice(0, 7) })),
    el('li', { textContent: `Parameter: ${p.source.parameter}` }),
    el('li', { textContent: `Signed links: ${p.source.signedLinks}` }),
    el('li', { textContent: `CONTROL_STATUS: ${p.source.controlStatus}` }),
    ...p.source.references.map((r) => el('li', {}, el('a', { href: r.url, textContent: where(r.url, p.source!.repository) }), `: ${r.what}`)),
  ))] : [])),
]));
