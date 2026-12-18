// Learn: plays a Lesson as steps, one message at a time, with its Bubble on the diagram and its
// decoded fields in the details. The explanations come from the Lesson steps (lesson.ts).
import { type Result, run } from './engine.ts';
import { type Project, type Scenario, forBuild, situated } from './project.ts';
import { $, el, store } from './dom.ts';
import { partyName, renderDiagram } from './diagram.ts';
import { messageDetail } from './detail.ts';
import { type Lesson, causeTag, lessonParts, lessonSteps } from './lesson.ts';
import { showBubble, timeBubble } from './bubble.ts';
import { type Playback, playback } from './playback.ts';
import { playbackControls } from './controls.ts';
import { lessonAddress, parseAddress, readProgress, startAt } from './progress.ts';
import { nextQuestion, quizCard, quizScore } from './quiz.ts';

type Keyed = Lesson & { key: string };
const files = import.meta.glob<{ default: Lesson }>('../lessons/*.json', { eager: true });
/** Each Lesson keeps its file name as `key`, its stable address (#lesson=…&step=…). */
const ALL: Keyed[] = Object.entries(files).map(([path, m]) => ({ ...m.default, key: path.match(/([^/]+)\.json$/)![1] }));
/** The main path, in order. */
const MAIN = ALL.filter((l) => l.order).sort((a, b) => a.order! - b.order!);
/** The More cases Lessons under each main Lesson, by title. */
const CASES = new Map(MAIN.map((m) => [m.key, ALL.filter((l) => l.parent === m.key).sort((a, b) => a.title.localeCompare(b.title))]));
const parentOf = (l: Keyed) => MAIN.find((m) => m.key === l.parent);
const STORE = 'payload-connector-sim:learn';
/** The address of this visit, read before the page clears a link's fragment (files.ts). */
const ARRIVED = location.hash;

/** `tryInBuild` opens a Lesson's Project in Build. */
export function learn(examples: Map<string, Project>, scenarios: (Scenario & { example: string; key: string })[], tryInBuild: (project: Project) => void) {
  const box = $('learn-diagram');
  let player: Playback | undefined;
  let draw = (_i: number, _ask?: HTMLElement) => {};
  let asking: HTMLElement | undefined; // the question card on show
  const progress = readProgress(store.get(STORE)); // not kept: each visit is a first visit
  const controls = playbackControls(() => player);
  const save = () => store.set(STORE, JSON.stringify(progress));
  // Quiz mode: off by default; the score counts the answered questions of every Lesson.
  const total = MAIN.flatMap((l) => lessonParts(l).flatMap((p) => p.messages)).filter((m) => m.quiz).length;
  const score = el('span', { className: 'count' });
  let keys: (string | undefined)[] = []; // the question key of each step of the open Lesson
  const passed = new Set<number>(); // questions answered or skipped while this Lesson is open
  const reset = () => {
    if (!confirm('CAUTION: This removes all your answers and your score. Select OK to continue.')) return;
    progress.answers = {};
    passed.clear();
    save();
    player ? player.go(player.index) : showScore(); // a question on this step shows again
  };
  const showScore = () => {
    if (!progress.quiz) return score.replaceChildren();
    const { right, answered } = quizScore(progress.answers);
    const n = nextQuestion(keys, progress.answers, passed);
    // A question at or before the step on show that is not on show: offer to go back to it.
    const back = player && n >= 0 && (n < player.index || (n === player.index && !player.held));
    const next = n >= 0 ? `Next question: step ${n + 1}.` : keys.some((k) => k) ? 'No more questions in this Lesson.' : 'This Lesson has no questions.';
    score.replaceChildren(`Correct: ${right} of ${answered} answered, ${total} questions. ${next} `,
      ...(back ? [el('button', { type: 'button', className: 'link', textContent: 'Go to the question', onclick: () => player!.go(n) }), ' '] : []),
      el('button', { type: 'button', className: 'link', textContent: 'Reset answers', onclick: reset }));
  };
  const quiz = el('input', { type: 'checkbox', checked: progress.quiz, onchange: () => {
    progress.quiz = quiz.checked;
    save();
    showScore();
    // Off while a question waits: show its message and play on.
    if (!quiz.checked && player?.held) { draw(player.index); player.held = false; controls.update(); }
  } });
  showScore();
  // A row of its own under the title, so that a long title never moves the controls.
  $('lesson-heading').parentElement!.after(el('div', { className: 'lesson-controls' }, controls.node, el('div', { className: 'group quiz-mode' }, el('label', {}, quiz, 'Quiz'), score)));

  const label = (l: Keyed) => (l.order ? `${MAIN.indexOf(l) + 1}. ${l.title}` : `More cases of ${parentOf(l)!.title}: ${l.title}`);
  const buttons = new Map(ALL.map((l) => [l.key, el('button', { type: 'button', onclick: () => open(l) },
    ...(l.order ? [el('span', { className: 'muted', textContent: `${MAIN.indexOf(l) + 1}.` })] : []), el('span', { textContent: l.title }), el('span', { className: 'done', textContent: '✓', hidden: true }))]));
  // More cases sit collapsed under their main Lesson, so that they do not crowd the path.
  const more = new Map(MAIN.filter((m) => CASES.get(m.key)!.length).map((m) => [m.key, el('details', { className: 'more' },
    el('summary', { textContent: `More cases (${CASES.get(m.key)!.length})` }), el('ol', {}, ...CASES.get(m.key)!.map((c) => el('li', {}, buttons.get(c.key)!))))]));
  $('lessons').replaceChildren(...MAIN.map((m) => el('li', {}, buttons.get(m.key)!, ...(more.has(m.key) ? [more.get(m.key)!] : []))));
  /** The outline: the Lesson on show, with its More cases open, and the finished Lessons with their mark. */
  let shown = '';
  function outline(current: string) {
    for (const l of ALL) {
      const b = buttons.get(l.key)!;
      const done = progress.done.includes(l.key);
      b.setAttribute('aria-current', String(l.key === current));
      b.ariaLabel = `${label(l)}${done ? ', finished' : ''}`;
      b.lastElementChild!.toggleAttribute('hidden', !done);
      if (l.key === current && l.parent) more.get(l.parent)!.open = true;
    }
    // A Lesson opened from a link or a return visit can be below the fold of the outline.
    if (current !== shown) buttons.get(current)!.scrollIntoView({ block: 'nearest' });
    shown = current;
  }

  /** Opens `lesson` at step `at` (from 1) and plays on from there; `hold` opens it paused. */
  function open(lesson: Keyed, at = 1, hold = false) {
    player?.stop();
    // A Lesson can play more than one Scenario: one list of steps, each with the run it belongs to.
    const steps = lessonParts(lesson).flatMap((part) => {
      const scenario = scenarios.find((s) => s.key === part.scenario)!;
      const project = examples.get(scenario.example)!;
      const result: Result = run(project, scenario);
      const name = (id: string) => partyName(result, id);
      return lessonSteps(result, part).steps.map((step) => ({ ...step, scenario, project, result, name }));
    });
    $('lesson-heading').textContent = lesson.order ? label(lesson) : `More cases: ${lesson.title}`;
    $('lesson-description').textContent = lesson.description ?? '';
    // "Try it in Build" opens the Scenario on show (it shows on the last step): one Project holds one Example.
    $('try-in-build').onclick = () => { const { project, scenario } = steps[player!.index]; tryInBuild(forBuild(project, scenario)); };
    let farthest = 0; // the arrows that played stay on show while an earlier one has the Bubble again
    passed.clear();
    keys = steps.map((s) => s.quiz && `${lesson.key}:${s.quiz.question}`);
    /** Step i, or with `ask`, the arrows before it and its question. */
    draw = (i, ask) => {
      const step = steps[i];
      const { scenario, project, result, name } = step;
      const e = result.log[step.entries[0]];
      asking = ask;
      if (ask) {
        const fresh = !ask.isConnected;
        renderDiagram(box, { shown: result.log.slice(0, step.entries[0]), result, selected: -1, expanded: new Set(), empty: [], choose: () => {} });
        box.append(ask);
        if (fresh) {
          ask.scrollIntoView({ block: 'nearest' });
          ask.querySelector('input')!.focus({ preventScroll: true });
        }
        $('learn-detail').replaceChildren(el('p', { className: 'muted small', textContent: 'Answer the question to see the next message. You can also continue without an answer.' }));
        return;
      }
      farthest = Math.max(farthest, i);
      // Back in an earlier Scenario of the Lesson, the arrows of that whole Scenario played.
      const shownTo = steps[farthest].result === result ? steps[farthest] : steps.filter((s) => s.result === result).at(-1)!;
      renderDiagram(box, {
        shown: result.log.slice(0, shownTo.entries.at(-1)! + 1), result, selected: step.entries[0], expanded: new Set(), empty: [],
        choose: (j) => player!.go(steps.findIndex((s) => s.result === result && s.entries.includes(j))), // another arrow: its Bubble again, and on from there
      });
      const first = steps.findIndex((s) => s.result === result); // step numbers run on across the Scenarios of a Lesson
      showBubble(box, step, result, () => $('learn-detail-pane').focus(), causeTag(step, steps.filter((s) => s.result === result), result, first));
      $('learn-detail').replaceChildren(...messageDetail(e, { project: situated(project, scenario), name, lookAt: step.lookAt }));
      $('learn-detail-pane').scrollTop = 0;
    };
    player = playback(steps, (i) => {
      const q = steps[i].quiz;
      const key = keys[i];
      if (progress.quiz && q && key && !progress.answers[key] && !passed.has(i)) {
        player!.held = true;
        draw(i, quizCard(q, (o) => {
          passed.add(i);
          if (o) progress.answers[key] = o;
          save();
          showScore();
        }, () => {
          draw(i);
          player!.held = false;
          controls.update();
        }));
      } else draw(i);
      controls.update();
      showScore();
      $('try-in-build').hidden = i < steps.length - 1; // the Lesson ends with it
      progress.lesson = lesson.key;
      progress.step = i + 1;
      if (i === steps.length - 1 && !progress.done.includes(lesson.key)) progress.done.push(lesson.key);
      outline(lesson.key);
      save();
      try {
        history.replaceState(null, '', lessonAddress(lesson.key, i + 1));
      } catch {} // a browser's limit on address changes: the Lesson still plays
    }, (ms, done) => timeBubble(box, ms, done));
    player.paused = hold;
    player.go(at - 1);
  }

  // The lanes follow the pane's width: draw the step on show again, without a restart of its hold.
  new ResizeObserver(() => { if (player && player.index >= 0 && box.clientWidth) draw(player.index, player.held ? asking : undefined); }).observe(box);
  // shortcut: an address typed into the open page loads the page again, open the step in place if links inside the site need it.
  addEventListener('hashchange', () => { if (parseAddress(location.hash)) location.reload(); });

  return {
    /** Learn is hidden: hold the step on show. */
    pause: () => player?.stop(),
    /** Learn is on show: play on from the step on show, else from where this visit starts. */
    resume: () => {
      if (player) return player.go(player.index);
      const at = startAt(ARRIVED, progress, (k) => buttons.has(k), MAIN[0].key);
      open(ALL.find((l) => l.key === at.lesson)!, at.step, at.hold);
    },
  };
}
