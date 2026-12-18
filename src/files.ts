// A Project in and out of the page: export, import, the share link and a Project file at a URL.
// What opening one did is said at the top of the page, where the run it replaced was.
import type { Project } from './project.ts';
import { withCatalogues } from './catalogue.ts';
import { $, el } from './dom.ts';
import { exportProject, parseProject, readFragment, shareFragment } from './project-io.ts';

/** Says at the top of the page what opening a Project did; `failed` marks a Project that was not opened. */
export function notice(text: string, { failed = false, errors = [] as string[], more = [] as Node[] } = {}) {
  const box = $('notice');
  const close = el('button', { type: 'button', className: 'close', textContent: 'Dismiss', onclick: () => { box.hidden = true; } });
  box.className = failed ? 'notice alert' : 'notice';
  box.replaceChildren(el('div', {}, el('span', { textContent: text }), ...more, ...(errors.length ? [el('ul', {}, ...errors.map((e) => el('li', { textContent: e })))] : [])), close);
  box.hidden = false;
  box.scrollIntoView({ block: 'nearest' });
}

/** Clears what the page said about the last Project: the notice, the share link and the status by the file buttons. */
export function forget() {
  $('notice').hidden = true;
  $('share-link').hidden = true;
  $('io-status').textContent = '';
}

const status = (text: string) => { $('io-status').textContent = text; };

export function projectFiles(ctx: { project(): Project; open(p: Project): void; openExample(key: string, scenario?: string): boolean }) {
  /** Opens a Project file's text, or says why it cannot. */
  function openText(text: string, from: string, ...more: Node[]) {
    const r = parseProject(text);
    if ('errors' in r) return notice(`The simulator did not open ${from}.`, { failed: true, errors: r.errors });
    ctx.open(r.project);
    notice(`The simulator opened ${r.project.name} from ${from}. `, { more });
  }

  async function openUrl(url: string) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const link = `${location.href.split('#')[0]}#url=${encodeURIComponent(url)}`;
      openText(await response.text(), url, el('a', { href: link, textContent: 'Link that opens this file' }));
    } catch (e) {
      notice(`The simulator cannot fetch ${url}: ${e}. The server must allow cross-origin reads, as raw.githubusercontent.com does.`, { failed: true });
    }
  }

  /** Opens a link's Project, if the address carries one. */
  async function openLinked() {
    const linked = await readFragment(location.hash);
    history.replaceState(null, '', location.pathname + location.search); // a reload then restores the edited Project
    if (!linked) return;
    if ('url' in linked) await openUrl(linked.url);
    else if ('project' in linked) {
      ctx.open(linked.project);
      notice(`The simulator opened ${linked.project.name} from the link.`);
    } else if ('example' in linked) {
      if (!ctx.openExample(linked.example, linked.scenario)) notice(`The link names an Example that this simulator does not have: ${linked.example}.`, { failed: true });
    } else notice('The simulator did not open the Project of the link. This is your last Project.', { failed: true, errors: linked.errors });
  }

  $('export').onclick = () => {
    const name = `${ctx.project().name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'}.json`;
    const a = el('a', { href: URL.createObjectURL(new Blob([exportProject(withCatalogues(ctx.project()))], { type: 'application/json' })), download: name });
    a.click();
    URL.revokeObjectURL(a.href);
    status(`The simulator exported ${name}.`);
  };
  ($('import') as HTMLInputElement).onchange = async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (file) openText(await file.text(), file.name);
    (e.target as HTMLInputElement).value = '';
  };
  $('share').onclick = async () => {
    const link = $('share-link') as HTMLInputElement;
    link.value = location.href.split('#')[0] + await shareFragment(ctx.project());
    link.hidden = false;
    link.select();
    const long = link.value.length > 4000 ? ` The link has ${link.value.length} characters. Some chat tools cut links of this length. If the link does not work, export the file.` : '';
    try {
      await navigator.clipboard.writeText(link.value);
      status(`The simulator copied the share link. The link contains the full Project. All persons with the link can see this Project.${long}`);
    } catch {
      status(`Copy the share link below. The link contains the full Project. All persons with the link can see this Project.${long}`);
    }
  };
  ($('open-url') as HTMLFormElement).onsubmit = (e) => {
    e.preventDefault();
    openUrl(($('url') as HTMLInputElement).value);
  };
  return { openLinked };
}
