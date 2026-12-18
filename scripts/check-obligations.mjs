// CI check: every bullet of the dialect's "How to Implement" lists (generic_payload.md and
// payload_metadata.md, at the dialect commit the vendored release pins) is an obligation in
// src/obligations.ts, and every Payload Manager bullet is a requirement item of some Example or
// marked not simulated. Usage: node scripts/check-obligations.mjs
// DIALECT_DOCS=<dir of docs/en/services> reads the pages from disk instead of fetching them.
import './node-mavlink.mjs';
import { readdirSync, readFileSync } from 'node:fs';
import { run } from '../src/engine.ts';
import { OBLIGATIONS, bulletOf } from '../src/obligations.ts';
import { implementBullets } from './implement-bullets.mjs';

const manifest = JSON.parse(readFileSync(new URL('../release/mavlink-m-0.0.0-manifest.json', import.meta.url)));
const page = async (name) => process.env.DIALECT_DOCS
  ? readFileSync(`${process.env.DIALECT_DOCS}/${name}.md`, 'utf8')
  : fetch(`https://raw.githubusercontent.com/Dronecode/mavlink-military/${manifest.commit}/docs/en/services/${name}.md`)
    .then((r) => { if (!r.ok) throw new Error(`${name}.md: HTTP ${r.status}`); return r.text(); });

const errors = [];
const bullets = [];
for (const [doc, name] of [['GP', 'generic_payload'], ['PM', 'payload_metadata']]) {
  for (const b of implementBullets(await page(name))) bullets.push({ ...b, doc });
}
const covered = (o) => bullets.filter((b) => bulletOf(o, b));

// Each obligation names one bullet, and each bullet has at least one obligation.
for (const o of OBLIGATIONS.filter((o) => o.implements)) {
  if (covered(o).length !== 1) errors.push(`src/obligations.ts: "${o.implements}" matches ${covered(o).length} bullets, 1 expected`);
}
// Every Payload Manager obligation appears in the requirements of at least one Example, unless not simulated.
const listed = new Set();
const examples = readdirSync(new URL('../examples', import.meta.url)).filter((f) => f.endsWith('.json'));
for (const f of examples) {
  const project = JSON.parse(readFileSync(new URL(`../examples/${f}`, import.meta.url)));
  for (const r of run(project, { name: 'free run', untilMs: 0 }).requirements) for (const k of r.implements ?? []) listed.add(k);
}
for (const b of bullets) {
  const own = OBLIGATIONS.filter((o) => o.implements && bulletOf(o, b));
  if (!own.length) { errors.push(`${b.doc} ${b.party}: no obligation for "${b.text.slice(0, 80)}…"`); continue; }
  if (b.party !== 'Payload Manager') continue;
  if (!own.some((o) => o.notSimulated || listed.has(o.implements))) errors.push(`${b.doc}: no Example's requirements list "${own[0].implements}"`);
}
for (const k of listed) if (!OBLIGATIONS.some((o) => o.implements === k)) errors.push(`src/validation.ts: requirement implements "${k}", which is no obligation`);

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`ok: ${bullets.length} How to Implement bullets, each an obligation; every Payload Manager one in an Example's requirements or marked not simulated`);
