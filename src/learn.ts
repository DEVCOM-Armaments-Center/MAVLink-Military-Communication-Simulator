// Learn: plays a Lesson as steps, one message at a time, with its Bubble on the diagram and its
// decoded fields in the details. The explanations come from the Lesson steps (lesson.ts).
import { type Result, run } from './engine.ts';
import { type Project, type Scenario, situated } from './project.ts';
import { $, el } from './dom.ts';
import { partyName, renderDiagram } from './diagram.ts';
import { messageDetail } from './detail.ts';
import { type Lesson, lessonParts, lessonSteps } from './lesson.ts';
import { showBubble } from './bubble.ts';
import { playback } from './playback.ts';
import { row, rowText } from './view.ts';

const files = import.meta.glob<{ default: Lesson }>('../lessons/*.json', { eager: true });
/** The main path, in order. */
const MAIN = Object.values(files).map((m) => m.default).filter((l) => l.order).sort((a, b) => a.order! - b.order!);

export function learn(examples: Map<string, Project>, scenarios: (Scenario & { example: string; key: string })[]) {
  const box = $('learn-diagram');
  let player: ReturnType<typeof playback> | undefined;
  let draw = (_i: number) => {};

  function open(lesson: Lesson) {
    player?.stop();
    // A Lesson can play more than one Scenario: one list of steps, each with the run it belongs to.
    const steps = lessonParts(lesson).flatMap((part) => {
      const scenario = scenarios.find((s) => s.key === part.scenario)!;
      const project = examples.get(scenario.example)!;
      const result: Result = run(project, scenario);
      const name = (id: string) => partyName(result, id);
      return lessonSteps(part, result).steps.map((step) => ({ ...step, scenario, project, result, name }));
    });
    $('lesson-heading').textContent = `${MAIN.indexOf(lesson) + 1}. ${lesson.title}`;
    for (const b of document.querySelectorAll<HTMLButtonElement>('#lessons button')) b.setAttribute('aria-current', String(b.dataset.title === lesson.title));
    draw = (i) => {
      const step = steps[i];
      const { scenario, project, result, name } = step;
      const e = result.log[step.entries[0]];
      const label = e.transfer === undefined ? rowText(row(e)) : `MAVLink FTP ${result.transfers[e.transfer].path}`;
      $('lesson-progress').textContent = `Step ${i + 1} of ${steps.length}`;
      renderDiagram(box, {
        shown: result.log.slice(0, step.entries.at(-1)! + 1), result, selected: step.entries[0], expanded: new Set(), empty: [],
        choose: (j) => player!.go(steps.findIndex((s) => s.result === result && s.entries.includes(j))), // an earlier arrow: its Bubble again, and on from there
      });
      showBubble(box, step, label, () => $('learn-detail-pane').focus());
      $('learn-detail').replaceChildren(...messageDetail(e, { project: situated(project, scenario), name, lookAt: step.lookAt }));
      $('learn-detail-pane').scrollTop = 0;
    };
    player = playback(steps, (i) => draw(i));
    player.go(0);
  }

  $('lessons').replaceChildren(...MAIN.map((l, n) => {
    const b = el('button', { type: 'button', onclick: () => open(l) }, el('span', { className: 'muted', textContent: `${n + 1}.` }), el('span', { textContent: l.title }));
    b.dataset.title = l.title;
    return el('li', {}, b);
  }));
  // The lanes follow the pane's width: draw the step on show again, without a restart of its hold.
  new ResizeObserver(() => { if (player && player.index >= 0 && box.clientWidth) draw(player.index); }).observe(box);

  return {
    /** Learn is hidden: hold the step on show. */
    pause: () => player?.stop(),
    /** Learn is on show: play on from the step on show, else Lesson 1 from its start. */
    resume: () => (player ? player.go(Math.max(0, player.index)) : open(MAIN[0])),
  };
}
