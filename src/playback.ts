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
  },
  /** Playback speed against Normal: halving from Normal to Slow, on the same scale past both ends. */
  get speed() { return 2 ** ((position - NORMAL) * 2); },
};

export type Playback = ReturnType<typeof playback>;

/** Plays `steps` through `show`; `go(i)` shows step i and, unless paused, plays on from there. `timed` gets each hold's time, or none when nothing plays on. */
export function playback(steps: { holdMs: number }[], show: (i: number) => void, timed?: (ms?: number) => void) {
  let index = -1;
  let paused = true; // a playback waits for Play, or for `paused = false`
  let held = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => { clearTimeout(timer); timed?.(); };
  const hold = () => {
    stop();
    if (paused || held || index < 0 || index >= steps.length - 1) return;
    const ms = steps[index].holdMs / pace.speed;
    timer = setTimeout(() => go(index + 1), ms);
    timed?.(ms);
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
