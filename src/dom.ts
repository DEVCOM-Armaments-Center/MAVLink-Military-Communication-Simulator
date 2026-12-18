// The page's DOM helpers, shared by every module that builds elements.
export const $ = (id: string) => document.getElementById(id)!;

export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (string | Node)[]): HTMLElementTagNameMap[K] => {
  const e = Object.assign(document.createElement(tag), props);
  // A link to another site, such as the specification, opens in a new tab: the simulator keeps its place.
  if (e instanceof HTMLAnchorElement && e.href && e.origin !== location.origin) Object.assign(e, { target: '_blank', rel: 'noopener' });
  e.append(...children);
  return e;
};

const SVG = 'http://www.w3.org/2000/svg';
export const svg = (tag: string, attrs: Record<string, string | number>, text?: string) => {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text) e.textContent = text;
  return e;
};

/** Site data kept in the browser. Blocked or full, a read gives null and a write does nothing: the page still runs. */
export const store = {
  get(key: string) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {}
  },
};
