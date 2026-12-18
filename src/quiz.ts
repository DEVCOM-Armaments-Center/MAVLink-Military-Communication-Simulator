// Quiz mode: the question card, the result of one choice, and the score from the answers that progress.ts keeps.
import type { Question } from './lesson.ts';
import { el } from './dom.ts';

/** How an answered question ends: right, or the answer was shown (two wrong choices, or "Show answer"). */
export type Outcome = 'right' | 'wrong';

/** What a choice gives after `wrong` wrong choices: right; the hint after the first wrong one; the answer after the second. */
export const attempt = (q: Question, choice: number, wrong: number) => (choice === q.answer ? 'right' : wrong ? 'answer' : 'hint');

export const quizScore = (answers: Record<string, Outcome>) => {
  const all = Object.values(answers);
  return { right: all.filter((a) => a === 'right').length, answered: all.length };
};

/** The index of the first step whose question (by `lesson:question` key) has no answer and was not passed; -1 if none. */
export const nextQuestion = (keys: (string | undefined)[], answers: Record<string, Outcome>, passed: Set<number>) =>
  keys.findIndex((k, i) => k !== undefined && !answers[k] && !passed.has(i));

/**
 * The card for `q`: choices, Check answer, Show answer and Continue without an answer. `answered` gets the
 * outcome once (none without an answer); `next` shows the message, after Continue or at once without an answer.
 */
export function quizCard(q: Question, answered: (o?: Outcome) => void, next: () => void) {
  let wrong = 0;
  const choices = q.choices.map((c, n) => el('label', { className: 'choice' }, el('input', { type: 'radio', name: 'quiz', value: String(n) }), el('span', { textContent: c })));
  const feedback = el('p', { className: 'feedback', role: 'status' });
  const check = el('button', { type: 'submit', textContent: 'Check answer' }); // not primary: Try it in Build is the one
  const reveal = el('button', { type: 'button', textContent: 'Show answer', onclick: () => end('wrong') });
  const skip = el('button', { type: 'button', textContent: 'Continue without an answer', onclick: () => { answered(); next(); } });
  const actions = el('div', { className: 'actions' }, check, reveal, skip);
  const form = el('form', { className: 'quiz', ariaLabel: 'Quiz question', onsubmit: (ev: Event) => {
    ev.preventDefault();
    const chosen = form.querySelector<HTMLInputElement>('input:checked');
    if (!chosen) return say('', 'Select an answer.');
    const r = attempt(q, Number(chosen.value), wrong);
    if (r === 'hint') { wrong++; chosen.checked = false; chosen.focus(); return say('wrong', `Not correct. Hint: ${q.hint}`); }
    end(r === 'right' ? 'right' : 'wrong');
  } }, el('fieldset', {}, el('legend', { textContent: q.question }), ...choices), feedback, actions);
  function say(kind: string, text: string) { feedback.className = `feedback ${kind}`; feedback.textContent = text; }
  function end(o: Outcome) {
    answered(o);
    choices.forEach((c, n) => { c.querySelector('input')!.disabled = true; c.classList.toggle('right', n === q.answer); });
    say(o, `${o === 'right' ? 'Correct.' : `The answer is: ${q.choices[q.answer]}.`} ${q.reason}`);
    const go = el('button', { type: 'button', textContent: 'Continue', onclick: next });
    actions.replaceChildren(go);
    go.focus();
  }
  return form;
}
