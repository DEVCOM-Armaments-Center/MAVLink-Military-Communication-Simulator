// The block workspace on the page, loaded on first use so that Blockly stays out of the main bundle.
// It shows the Project through toBlocks and reports each edit through fromBlocks: the Project JSON
// stays the only thing saved.
import * as Blockly from 'blockly/core';
import * as En from 'blockly/msg/en';
import { BLOCKS, fromBlocks, toBlocks } from './blocks.ts';
import type { Project } from './project.ts';

Blockly.setLocale(En as any);
Blockly.common.defineBlocksWithJsonArray(BLOCKS);

const category = (name: string, colour: number, prefix: string) => ({
  kind: 'category', name, colour, contents: BLOCKS.filter((b) => b.type.startsWith(prefix)).map((b) => ({ kind: 'block', type: b.type })),
});
const toolbox = {
  kind: 'categoryToolbox',
  contents: [category('Device', 260, 'device'), category('Operators', 210, 'operator'), category('Connector', 10, 'fault'), category('Scenario', 60, 'scenario')],
};

/** Puts a workspace in `host`; `edited` gets the Project after each change the visitor makes in it. */
export function blockEditor(host: HTMLElement, edited: (project: Project) => void) {
  const ws = Blockly.inject(host, { toolbox, renderer: 'zelos', trashcan: true, sounds: false, zoom: { controls: true, wheel: true, startScale: 0.7 } });
  let project: Project;
  let loading = false;
  let timer = 0;
  ws.addChangeListener((e) => {
    if (loading || e.isUiEvent || ws.isDragging()) return;
    clearTimeout(timer);
    timer = window.setTimeout(() => edited((project = fromBlocks(Blockly.serialization.workspaces.save(ws) as any, project))), 150);
  });
  return {
    /** Shows `p`, replacing whatever the workspace held. */
    show(p: Project) {
      project = p;
      loading = true;
      Blockly.Events.disable();
      Blockly.serialization.workspaces.load(toBlocks(p) as any, ws);
      ws.cleanUp();
      Blockly.Events.enable();
      loading = false;
      Blockly.svgResize(ws);
    },
    resize: () => Blockly.svgResize(ws),
  };
}
