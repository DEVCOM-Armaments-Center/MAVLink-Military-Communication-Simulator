// Step playback: shows one step, holds it for its hold time, then shows the next. No clock-driven playback.

const PACE = 'payload-connector-sim:pace';
/** How much longer Slow holds each step. */
const SLOW = 2;
let slow = false;
try {
  slow = localStorage.getItem(PACE) === 'slow';
} catch {} // site data blocked: Normal

/** The pace of every playback on the site, kept in the browser. */
export const pace = {
  get slow() { return slow; },
  set slow(v: boolean) {
    slow = v;
    try {
      localStorage.setItem(PACE, v ? 'slow' : 'normal');
    } catch {} // site data blocked: the pace holds for this visit
  },
};

export type Playback = ReturnType<typeof playback>;

/** Plays `steps` through `show`; `go(i)` shows step i and, unless paused, plays on from there. */
export function playback(steps: { holdMs: number }[], show: (i: number) => void) {
  let index = -1;
  let paused = false;
  let held = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => clearTimeout(timer);
  const hold = () => {
    stop();
    if (!paused && !held && index >= 0 && index < steps.length - 1) timer = setTimeout(() => go(index + 1), steps[index].holdMs * (slow ? SLOW : 1));
  };
  const go = (i: number) => {
    index = Math.max(0, Math.min(steps.length - 1, i));
    held = false;
    show(index);
    hold();
  };
  return {
    go, stop,
    get index() { return index; },
    /** The index of the last step. */
    last: steps.length - 1,
    get paused() { return paused; },
    /** Paused, the step on show stays; played again, its hold starts again. */
    set paused(p: boolean) { paused = p; hold(); },
    /** A Quiz mode question holds the step on show until it is answered or skipped; showing a step ends the hold. */
    get held() { return held; },
    set held(h: boolean) { held = h; hold(); },
  };
}
