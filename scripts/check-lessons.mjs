// CI check: every Lesson (lessons/*.json) is valid against lesson.schema.json, names built-in
// Scenarios, every built-in Scenario is in a Lesson, and its text points only at messages its run sends and at fields those messages have.
// A quiz question's correct choice must name the message that comes next; a main Lesson has one to three.
// Usage: node scripts/check-lessons.mjs
import './node-mavlink.mjs';
import { readdirSync, readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import { run } from '../src/engine.ts';
import { lessonParts, lessonSteps } from '../src/lesson.ts';

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
const validate = new Ajv({ allErrors: true }).compile(read('lesson.schema.json'));
const errors = [];
const played = new Set();
const lessons = readdirSync(new URL('../lessons', import.meta.url)).filter((f) => f.endsWith('.json')).sort();
for (const f of lessons) {
  const file = `lessons/${f}`;
  const lesson = read(file);
  if (!validate(lesson)) { for (const e of validate.errors) errors.push(`${file}${e.instancePath}: ${e.message}`); continue; }
  let count = 0, failed = false;
  for (const part of lessonParts(lesson)) {
    played.add(part.scenario);
    let scenario, project;
    try {
      scenario = read(`scenarios/${part.scenario}.json`);
      project = read(`examples/${scenario.example}.json`);
    } catch {
      errors.push(`${file}: no built-in Scenario ${part.scenario} with its Example`);
      failed = true;
      continue;
    }
    const { steps, problems } = lessonSteps(part, run(project, scenario));
    for (const p of problems) errors.push(`${file} (${part.scenario}): ${p}`);
    count += steps.length;
    failed ||= problems.length > 0;
  }
  const questions = lessonParts(lesson).flatMap((p) => p.messages).filter((m) => m.quiz).length;
  if (lesson.order && (questions < 1 || questions > 3)) { errors.push(`${file}: a main Lesson has one to three quiz questions, not ${questions}`); failed = true; }
  if (lesson.parent && !lessons.includes(`${lesson.parent}.json`)) errors.push(`${file}: no main Lesson ${lesson.parent}`);
  console.log(`${failed ? 'FAILED' : 'ok'}: ${file}, ${count} steps`);
}
// Every built-in Scenario is reachable in Learn, on the main path or as a More cases Lesson.
for (const f of readdirSync(new URL('../scenarios', import.meta.url)).filter((f) => f.endsWith('.json'))) {
  if (!played.has(f.slice(0, -5))) errors.push(`scenarios/${f}: no Lesson plays this Scenario`);
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
