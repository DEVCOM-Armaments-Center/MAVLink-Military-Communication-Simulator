// Playback controls: Back, Pause or Play, Next, the step count and the pace. Learn shows them
// above its diagram; Build can put the same node in its top bar.
import { el } from './dom.ts';
import { type Playback, pace } from './playback.ts';

/** The controls for the playback that `player()` gives now. Call `update()` after each step it shows. */
export function playbackControls(player: () => Playback | undefined) {
  const move = (by: number) => () => { const p = player(); p?.go(p.index + by); };
  const back = el('button', { type: 'button', textContent: 'Back', onclick: move(-1) });
  const next = el('button', { type: 'button', textContent: 'Next', onclick: move(1) });
  const toggle = el('button', { type: 'button', className: 'toggle', onclick: () => {
    const p = player();
    if (p) p.paused = !p.paused;
    update();
  } });
  const count = el('span', { className: 'count' });
  const shown = el('output');
  const slider = el('input', { type: 'range', name: 'pace', min: '0', max: '1', step: '0.05', value: String(pace.position), oninput: () => { pace.position = Number(slider.value); speed(); } });
  const speed = () => { shown.textContent = `${pace.speed.toFixed(2).replace(/\.?0+$/, '')}×`; slider.setAttribute('aria-valuetext', shown.textContent); };
  speed();
  function update() {
    const p = player();
    slider.value = String(pace.position); // Learn and Build each have a slider for the one pace
    speed();
    back.disabled = !p || p.index <= 0;
    // Nothing plays on from the last step, or past a question that waits for its answer.
    next.disabled = toggle.disabled = !p || p.index >= p.last || p.held;
    toggle.textContent = p?.paused ? 'Play' : 'Pause';
    count.textContent = p && p.index >= 0 ? `Step ${p.index + 1} of ${p.last + 1}` : '';
  }
  update();
  const node = el('fieldset', { className: 'group playback' },
    el('legend', { className: 'sr', textContent: 'Playback' }), back, toggle, next, count, el('label', {}, 'Speed', slider, shown));
  return { node, update, toggle };
}
