// CI check: every shipped Example, built-in Scenario and preset is valid against project.schema.json,
// and replays with every checkpoint met. The engine refuses a catalogue section that fails the
// dialect's catalogue schema (release/payloads.schema.json), so a refused Example fails here. Usage: node scripts/check-scenarios.mjs
import './node-mavlink.mjs';
import { readdirSync, readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import { check } from '../src/checkpoints.ts';
import { run } from '../src/engine.ts';
import { situated } from '../src/project.ts';
import { MANIFEST_FILE, MANIFEST_SHA256 } from '../src/release.ts';

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
const folder = (dir) => readdirSync(new URL(`../${dir}`, import.meta.url)).filter((f) => f.endsWith('.json')).sort()
  .map((f) => ({ file: `${dir}/${f}`, key: f.slice(0, -5), doc: read(`${dir}/${f}`) }));
const errors = [];

// The digest the simulated parties send must be the vendored release's.
const sums = readFileSync(new URL('../release/SHA256SUMS', import.meta.url), 'utf8');
if (!sums.includes(`${MANIFEST_SHA256}  ${MANIFEST_FILE}`)) errors.push('src/release.ts: MANIFEST_SHA256 is not the manifest digest in release/SHA256SUMS');

const ajv = new Ajv({ allErrors: true });
ajv.addSchema(read('project.schema.json'), 'project');
const validate = (file, doc, ref) => {
  const ok = ajv.validate(ref, doc);
  for (const e of ok ? [] : ajv.errors) errors.push(`${file}${e.instancePath}: ${e.message}`);
  return ok;
};

validate('presets.json', read('presets.json'), 'project#/$defs/presets');

const examples = new Map();
for (const { file, key, doc } of folder('examples')) {
  if (!validate(file, doc, 'project')) continue;
  examples.set(key, doc);
  try {
    const { refusals } = run(doc, { name: 'free run', untilMs: 10000 });
    for (const r of refusals) errors.push(`${file}: refused: ${r.text}`);
    console.log(`${refusals.length ? 'REFUSED' : 'ok'}: ${file} runs`);
  } catch (e) {
    errors.push(`${file}: the engine failed: ${e.stack}`);
  }
}

for (const { file, doc } of folder('scenarios')) {
  if (!validate(file, doc, 'project#/$defs/builtInScenario')) continue;
  const project = examples.get(doc.example);
  if (!project) {
    errors.push(`${file}: no valid Example named ${doc.example}`);
    continue;
  }
  // A Situation must leave a valid Project, as an Example file is.
  if (!validate(`${file}/situation`, situated(project, doc), 'project')) continue;
  const results = check(run(project, doc), doc.checkpoints);
  for (const r of results.filter((r) => !r.met)) errors.push(`${file}: missed checkpoint: ${r.label}`);
  console.log(`${results.every((r) => r.met) ? 'ok' : 'FAILED'}: ${file} on ${doc.example}, ${results.filter((r) => r.met).length}/${results.length} checkpoints`);
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
