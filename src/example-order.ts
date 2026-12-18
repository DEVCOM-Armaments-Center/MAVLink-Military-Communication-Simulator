// The Example list, simple to complex: a first visit opens the first. An Example not listed goes last.
const ORDER = [
  'flashlight', 'first-aid-dropper', 'recovery-parachute', 'esad-store', 'gripper', 'fiber-port',
];
const rank = (key: string) => (ORDER.includes(key) ? ORDER.indexOf(key) : ORDER.length);

/** The Examples by key, in ORDER. */
export const ordered = <T>(examples: Map<string, T>) => new Map([...examples].sort(([a], [b]) => rank(a) - rank(b)));
