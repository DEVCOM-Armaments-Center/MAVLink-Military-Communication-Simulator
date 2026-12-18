// Step playback: shows one step, holds it for its hold time, then shows the next. No clock-driven playback.

/** Plays `steps` through `show`; `go(i)` jumps to step i and plays on from there. */
export function playback(steps: { holdMs: number }[], show: (i: number) => void) {
  let index = -1;
  let timer = 0;
  const stop = () => clearTimeout(timer);
  const go = (i: number) => {
    stop();
    index = i;
    show(i);
    if (i < steps.length - 1) timer = window.setTimeout(() => go(i + 1), steps[i].holdMs);
  };
  return { go, stop, get index() { return index; } };
}
