// CI check: every Lesson (lessons/*.json) is valid against lesson.schema.json, names a built-in
// Scenario, and its text points only at messages its run sends and at fields those messages have.
// Usage: node scripts/check-lessons.mjs
import './node-mavlink.mjs';
import { readdirSync, readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import { run } from '../src/engine.ts';
import { lessonSteps } from '../src/lesson.ts';

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
const validate = new Ajv({ allErrors: true }).compile(read('lesson.schema.json'));
const errors = [];
const lessons = readdirSync(new URL('../lessons', import.meta.url)).filter((f) => f.endsWith('.json')).sort();
for (const f of lessons) {
  const file = `lessons/${f}`;
  const lesson = read(file);
  if (!validate(lesson)) { for (const e of validate.errors) errors.push(`${file}${e.instancePath}: ${e.message}`); continue; }
  let scenario, project;
  try {
    scenario = read(`scenarios/${lesson.scenario}.json`);
    project = read(`examples/${scenario.example}.json`);
  } catch {
    errors.push(`${file}: no built-in Scenario ${lesson.scenario} with its Example`);
    continue;
  }
  const { steps, problems } = lessonSteps(lesson, run(project, scenario));
  for (const p of problems) errors.push(`${file}: ${p}`);
  if (lesson.parent && !lessons.includes(`${lesson.parent}.json`)) errors.push(`${file}: no main Lesson ${lesson.parent}`);
  console.log(`${problems.length ? 'FAILED' : 'ok'}: ${file}, ${steps.length} steps`);
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
