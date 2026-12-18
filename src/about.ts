// The about page's Router presets, listed from the presets file, each with its pinned source.
import presets from '../presets.json';
import type { Presets } from './project.ts';

const el = (tag: string, props: Record<string, unknown> = {}, ...children: (Node | string)[]) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

document.getElementById('presets')!.replaceChildren(...(presets as Presets).routers.flatMap((p) => [
  el('dt', { textContent: p.name }),
  el('dd', {}, el('p', { textContent: p.provenance }), ...(p.source ? [el('ul', {},
    el('li', { textContent: `Source: ${p.source.firmware}, commit ${p.source.commit}.` }),
    el('li', { textContent: `Parameter: ${p.source.parameter}` }),
    el('li', { textContent: `Signed links: ${p.source.signedLinks}` }),
    el('li', { textContent: `CONTROL_STATUS: ${p.source.controlStatus}` }),
    ...p.source.references.map((r) => el('li', {}, `${r.what}: `, el('a', { href: r.url, textContent: r.url.replace(/^https:\/\/github\.com\//, '').replace(/\/blob\/([0-9a-f]{7})[0-9a-f]+/, '@$1') }))),
  )] : [])),
]));
