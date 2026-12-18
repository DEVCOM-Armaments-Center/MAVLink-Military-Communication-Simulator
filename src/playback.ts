// Step playback: shows one step, holds it for its hold time, then shows the next. No clock-driven playback.
import { store } from './dom.ts';

const PACE = 'payload-connector-sim:pace';
/** Slider positions, 0 to 1, of the old Slow (each step held twice as long) and Normal settings. */
export const SLOW = 0.25, NORMAL = 0.75;
const kept = store.get(PACE);
let position = kept === 'slow' ? SLOW : Number.isFinite(Number(kept)) && kept !== null ? Number(kept) : NORMAL;

/** The pace of every playback on the site, kept in the browser. */
export const pace = {
  /** The Speed slider's position, 0 to 1. */
  get position() { return position; },
  set position(v: number) {
    position = v;
    store.set(PACE, String(v)); // not kept: the pace holds for this visit
    retime(); // the step on show plays out the rest of its hold at the new speed
  },
  /** Playback speed against Normal: halving from Normal to Slow, on the same scale past both ends. */
  get speed() { return 2 ** ((position - NORMAL) * 2); },
};

/** Re-times the hold that runs now, if any: only one playback is on show at a time. */
let retime = () => {};

export type Playback = ReturnType<typeof playback>;

/**
 * Plays `steps` through `show`; `go(i)` shows step i and, unless paused, plays on from there.
 * `timed` gets the time left before the next step and the part of the hold already done, or nothing when nothing plays on.
 */
export function playback(steps: { holdMs: number }[], show: (i: number) => void, timed?: (ms?: number, done?: number) => void) {
  let index = -1;
  let paused = true; // a playback waits for Play, or for `paused = false`
  let held = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let left = 0; // hold left, in ms at 1x
  let since = 0; // when the timer started, and its speed
  let rate = 1;
  const stop = () => { clearTimeout(timer); timer = undefined; timed?.(); };
  const run = () => {
    since = performance.now();
    rate = pace.speed;
    timer = setTimeout(() => go(index + 1), left / rate);
    timed?.(left / rate, 1 - left / steps[index].holdMs);
    retime = () => {
      if (timer === undefined) return;
      clearTimeout(timer);
      left = Math.max(0, left - (performance.now() - since) * rate);
      run();
    };
  };
  const hold = () => {
    stop();
    if (paused || held || index < 0 || index >= steps.length - 1) return;
    left = steps[index].holdMs;
    run();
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
