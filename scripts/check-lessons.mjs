// CI check: every Lesson (lessons/*.json) is valid against lesson.schema.json, names built-in
// Scenarios, every built-in Scenario is in a Lesson, and its text points only at messages its run sends and at fields those messages have.
// A Why that says it answers step N must agree with the cause in the run's log.
// A quiz question's correct choice must name the message that comes next; a main Lesson has one to three.
// The Project that "Try it in Build" opens must be valid and send the messages of the Lesson's last Scenario, the one on show at its end.
// Usage: node scripts/check-lessons.mjs
import './node-mavlink.mjs';
import { readdirSync, readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import { run } from '../src/engine.ts';
import { lessonParts, lessonSteps, wrongAnswers } from '../src/lesson.ts';
import { forBuild } from '../src/project.ts';
import { schemaErrors } from '../src/project-io.ts';

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
const validate = new Ajv({ allErrors: true }).compile(read('lesson.schema.json'));
const errors = [];
const sent = ({ log }) => log.map((e) => `${e.receivedMs} ${e.from} ${e.name}`).join();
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
    const result = run(project, scenario);
    const { steps, problems } = lessonSteps(result, part);
    problems.push(...wrongAnswers(steps, result, count)); // step numbers run on across the Scenarios of a Lesson
    if (part === lessonParts(lesson).at(-1)) {
      const built = forBuild(project, scenario);
      for (const e of schemaErrors(built)) problems.push(`the Project for Build${e.path}: ${e.message}`);
      if (sent(run(built, built.scenarios[0])) !== sent(result)) problems.push('the Project for Build does not send the messages of the Lesson');
    }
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
