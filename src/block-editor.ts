// The block workspace on the page, loaded on first use so that Blockly stays out of the main bundle.
// It shows the Project through toBlocks and reports each edit through fromBlocks: the Project JSON
// stays the only thing saved. The workspace holds one part of the Project at a time, the part a
// step edits; the other parts are kept as blocks, so that every edit still yields the whole Project.
import * as Blockly from 'blockly/core';
import * as En from 'blockly/msg/en';
import { BLOCKS, fromBlocks, settingsSchema, toBlocks, type WorkspaceState } from './blocks.ts';
import type { Project } from './project.ts';

Blockly.setLocale(En as any);
Blockly.common.defineBlocksWithJsonArray(BLOCKS);

export type Part = 'objects' | 'parties' | 'scenarios';
const PART: Record<string, Part> = { project: 'objects', device: 'objects', client: 'parties', connector: 'parties', scenario: 'scenarios' };
type Blocks = NonNullable<WorkspaceState['blocks']>['blocks'];

const types = (prefix: string) => BLOCKS.map((b) => b.type).filter((t) => t.startsWith(prefix));
const category = (name: string, colour: number, contents: string[]) => ({ kind: 'category', name, colour: String(colour), contents: contents.map((type) => ({ kind: 'block', type })) });
const DEVICE = category('Device', 260, ['function_device', ...types('device_')]);
/** What each step can add, by category. Step 1 shows the same part as step 2, with only Payload Managers to add. */
const TOOLBOXES: Record<number, { part: Part; contents: Blockly.utils.toolbox.ToolboxItemInfo[] }> = {
  1: { part: 'objects', contents: [category('Manager', 160, ['manager'])] },
  2: { part: 'objects', contents: [category('Payload', 120, ['payload']), category('Function', 190, ['function']), DEVICE] },
  3: { part: 'parties', contents: [category('Client', 330, ['client'])] },
  4: {
    part: 'scenarios',
    contents: [category('Scenario', 60, ['scenario']), category('Operator', 210, types('operator_')), category('Fault', 10, types('fault_')), category('Device', 260, ['device', ...types('device_')])],
  },
};

/** A block's settings, kept on it as JSON: `data` is a copy to edit with `schema` (none: the block shows everything), `save` writes it back. */
export interface Selection { type: string; schema?: Record<string, any>; data: Record<string, unknown>; save(data: Record<string, unknown>): void }

/**
 * Puts a workspace in `host`. `edited` gets the Project after each change the visitor makes in it;
 * `selected` gets the settings of the block the visitor selects.
 */
export function blockEditor(host: HTMLElement, edited: (project: Project) => void, selected: (s: Selection | null) => void) {
  const ws = Blockly.inject(host, { toolbox: { kind: 'categoryToolbox', contents: TOOLBOXES[1].contents }, renderer: 'zelos', trashcan: true, sounds: false, move: { scrollbars: true, drag: true, wheel: false }, zoom: { controls: true, wheel: true, startScale: host.clientWidth < 600 ? 0.45 : 0.6 } });
  const parts: Record<Part, Blocks> = { objects: [], parties: [], scenarios: [] };
  let part: Part = 'objects';
  let where: Record<string, string> = {}; // the block behind each JSON Pointer
  let loading = false;
  let timer = 0;
  const all = () => ({ blocks: { languageVersion: 0, blocks: [...parts.objects, ...parts.parties, ...parts.scenarios] } });
  const report = () => {
    timer = 0;
    parts[part] = (Blockly.serialization.workspaces.save(ws) as WorkspaceState).blocks?.blocks ?? [];
    where = {};
    edited(fromBlocks(all(), where));
  };
  ws.addChangeListener((e) => {
    if (e.type === Blockly.Events.SELECTED) {
      const b = ws.getBlockById((e as Blockly.Events.Selected).newElementId ?? '');
      return selected(b ? {
        type: b.type,
        schema: settingsSchema(b.type),
        data: b.data ? JSON.parse(b.data) : {},
        save(data) {
          b.data = Object.keys(data).length ? JSON.stringify(data) : null;
          report();
        },
      } : null);
    }
    if (loading || e.isUiEvent || ws.isDragging()) return;
    clearTimeout(timer);
    timer = window.setTimeout(report, 150);
  });
  let stepNo = 1;
  // Step 1 is about the Payload Managers: their Payloads fold to one line each until step 2.
  const fold = () => {
    Blockly.Events.disable();
    for (const b of ws.getBlocksByType('payload', false)) b.setCollapsed(stepNo === 1);
    Blockly.Events.enable();
  };
  const load = () => {
    loading = true;
    Blockly.Events.disable();
    Blockly.serialization.workspaces.load({ blocks: { languageVersion: 0, blocks: parts[part] } }, ws);
    fold();
    ws.cleanUp();
    Blockly.Events.enable();
    // The blocks on show now have ids: keep them, so that a problem's path leads to its block.
    parts[part] = (Blockly.serialization.workspaces.save(ws) as WorkspaceState).blocks?.blocks ?? [];
    where = {};
    fromBlocks(all(), where);
    loading = false;
    Blockly.svgResize(ws);
    ws.scroll(0, 0);
    selected(null);
  };
  return {
    /** Shows `p`, replacing whatever the blocks held. */
    show(p: Project) {
      clearTimeout(timer);
      timer = 0;
      for (const k of Object.keys(parts) as Part[]) parts[k] = [];
      for (const b of toBlocks(p).blocks!.blocks) parts[PART[b.type]].push(b);
      load();
    },
    /** Shows the part of the Project that step `n` edits, with the blocks it can add. */
    step(n: number) {
      if (timer) { clearTimeout(timer); report(); } // an edit not yet reported belongs to the part on show
      ws.updateToolbox({ kind: 'categoryToolbox', contents: TOOLBOXES[n].contents });
      if (TOOLBOXES[n].part !== part) {
        part = TOOLBOXES[n].part;
        load();
      }
      stepNo = n;
      fold();
      Blockly.svgResize(ws);
    },
    /** Shows each problem on the block of the longest JSON Pointer it starts with; returns the problems with no block on show. */
    mark(problems: { path: string; message: string }[]) {
      for (const b of ws.getAllBlocks(false)) b.setWarningText(null);
      const texts = new Map<Blockly.BlockSvg, string[]>();
      const off = problems.filter(({ path, message }) => {
        // The Project block stands for its own keys only: a problem with the Clients or Scenarios lists belongs to their step.
        const at = Object.keys(where).filter((k) => path === k || (path.startsWith(`${k}/`) && (k || /^\/(name|description|version|payloadManagers)(\/|$)/.test(path))))
          .sort((a, b) => b.length - a.length)[0];
        const b = at === undefined ? null : ws.getBlockById(where[at]);
        if (!b) return true;
        texts.set(b, [...(texts.get(b) ?? []), `${path.slice(at.length).replace(/^\//, '') || 'This block'}: ${message}`]);
        return false;
      });
      for (const [b, t] of texts) b.setWarningText(t.join('\n'));
      return off;
    },
    resize: () => Blockly.svgResize(ws),
  };
}
