// The Example list, simple to complex: a first visit opens the first. An Example not listed goes last.
const ORDER = [
  'flashlight', 'light-bar', 'laser-pointer', 'laser-pointer-two-clients', 'laser-pointer-no-timesync', 'flashlight-no-dialect-support',
  'first-aid-dropper', 'recovery-parachute', 'esad-store', 'searchlight', 'cargo-winch', 'gripper', 'gripper-two-clients', 'winch',
  'linear-actuator', 'survey-recorder', 'fiber-port', 'two-managers-router', 'laser-pointer-operator-control', 'linear-actuator-operator-control',
];
const rank = (key: string) => (ORDER.includes(key) ? ORDER.indexOf(key) : ORDER.length);

/** The Examples by key, in ORDER. */
export const ordered = <T>(examples: Map<string, T>) => new Map([...examples].sort(([a], [b]) => rank(a) - rank(b)));
