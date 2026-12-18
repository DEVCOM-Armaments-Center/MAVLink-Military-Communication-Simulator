// The About page's generated parts: who implements what, the simulator's readings, and the Router
// presets with their pinned sources. Each comes from the data the simulator runs on, so it cannot drift.
import presets from '../presets.json';
import { CATALOGUE_RULES } from './catalogue.ts';
import { BOUNDED_MS, LEASE_PERIOD_MS, RETRY_MS, ROUND_TRIP_MS, SILENCE_MS, TIMEOUT_MS, VALID_FOR_MS } from './client.ts';
import { DRIFT_PPM, ESTIMATE_LIFETIME_MS, PROBE_MS, REPORT_UNCERTAINTY_USEC, TOLERANCE_MS } from './clock.ts';
import { BITS_PER_BYTE, DEFAULT_BPS } from './engine.ts';
import { CURRENT_SEQUENCE_MS } from './events.ts';
import { RENEW_MS, VALID_MS } from './manager.ts';
import { EVENT_RULES } from './events.ts';
import { FTP_RULES } from './ftp.ts';
import { INHIBIT_RENEW_MS, INHIBIT_RULES, INHIBIT_VALID_MS, MEASUREMENT_VALID_MS, REPLY_WAIT_MS } from './inhibitions.ts';
import { OBLIGATIONS, type Party, type Topic } from './obligations.ts';
import type { Presets } from './project.ts';
import { type Rule, RULES } from './rules.ts';
import { BUDGET_SHARE, REPLY_WINDOW_MS, STREAM_RULES } from './streams.ts';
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
// Each reading folded under the rule it qualifies, so the list stays one line an item; the heading says it is a reading.
const unprefixed = (t: string) => t.replace(/^(?:The simulator’s (?:reading|choice)[^:]*|Simulator interpretation): (.)/, (_, c: string) => c.toUpperCase());
$('readings').replaceChildren(...readings.map((r) => el('li', {}, el('details', {}, el('summary', { textContent: r.text }), unprefixed(r.reading!), ' ', el('a', { href: r.href, textContent: 'Read the rule' })))));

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

// The values every run uses, where the specification gives an example or none.
const NUMBERS: [string, string][] = [
  ['PAYLOAD_STATE validity', `${VALID_MS} ms`],
  ['PAYLOAD_STATE renewal interval', `${RENEW_MS} ms`],
  ['Renewals after a function leaves a kept-current state', `${3 * VALID_MS} ms (three validity periods)`],
  ['PAYLOAD_INHIBIT validity and renewal', `${INHIBIT_VALID_MS} ms, renewal every ${INHIBIT_RENEW_MS} ms`],
  ['PAYLOAD_MEASUREMENT validity', `${MEASUREMENT_VALID_MS} ms`],
  ['Reply window for a query, at the Payload Manager and the Client', `${REPLY_WINDOW_MS} ms, ${REPLY_WAIT_MS} ms`],
  ['Periodic budget for stream rules', `${BUDGET_SHARE * 100}% of the link. The reserve has the rest.`],
  ['valid_for_msec on a request of a Client', `${VALID_FOR_MS} ms`],
  ['Client resends a request that has no final status after', `${RETRY_MS} ms with no reply`],
  ['The outcome is unknown to the Client after', `${TIMEOUT_MS} ms`],
  ['Round-trip allowance, and the bounded time for epoch probes', `${ROUND_TRIP_MS} ms, ${BOUNDED_MS} ms`],
  ['Time with no message before the Client tells its operator', `${SILENCE_MS} ms (three missed HEARTBEATs)`],
  ['Verification period of the inventory lease', `${LEASE_PERIOD_MS} ms`],
  ['Link speed when the Project does not set one', `${DEFAULT_BPS} bit/s, ${BITS_PER_BYTE} bits for each byte`],
  ['Maximum clock error that a Payload Manager accepts', `${TOLERANCE_MS} ms`],
  ['time_uncertainty_usec on reports', `${REPORT_UNCERTAINTY_USEC} µs`],
  ['TIMESYNC exchange interval, estimate lifetime, drift', `${PROBE_MS} ms, ${ESTIMATE_LIFETIME_MS} ms, ${DRIFT_PPM} ppm`],
  ['CURRENT_EVENT_SEQUENCE interval', `${CURRENT_SEQUENCE_MS} ms`],
  ['HEARTBEAT interval', '1000 ms'],
];
$('numbers').replaceChildren(el('tbody', {}, ...NUMBERS.map(([what, value]) => el('tr', {}, el('th', { scope: 'row', textContent: what }), el('td', { textContent: value })))));
