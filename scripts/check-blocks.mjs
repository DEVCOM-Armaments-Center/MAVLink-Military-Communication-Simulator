// CI check: every Example, and every built-in Scenario placed in its Example (with its Situation applied), comes back unchanged from
// Project JSON -> blocks -> Blockly -> Project JSON. Compared as canonical JSON: key order means nothing,
// array order and every value do. Usage: node scripts/check-blocks.mjs
import * as Blockly from 'blockly';
import { readdirSync, readFileSync } from 'node:fs';
import { BLOCKS, fromBlocks, toBlocks } from '../src/blocks.ts';
import { canonical } from '../src/profiles.ts';
import { situated } from '../src/project.ts';

Blockly.common.defineBlocksWithJsonArray(BLOCKS);
const folder = (dir) => readdirSync(new URL(`../${dir}`, import.meta.url)).filter((f) => f.endsWith('.json')).sort()
  .map((f) => [`${dir}/${f}`, JSON.parse(readFileSync(new URL(`../${dir}/${f}`, import.meta.url), 'utf8'))]);
const examples = folder('examples');
const byKey = new Map(examples.map(([file, p]) => [file.slice('examples/'.length, -5), p]));
const cases = [...examples, ...folder('scenarios').map(([file, s]) => [file, { ...situated(byKey.get(s.example), s), scenarios: [s] }])];
const failed = cases.filter(([file, project]) => {
  const ws = new Blockly.Workspace();
  Blockly.serialization.workspaces.load(toBlocks(project), ws);
  const back = fromBlocks(Blockly.serialization.workspaces.save(ws));
  ws.dispose();
  const ok = canonical(back) === canonical(project);
  console.log(`${ok ? 'ok' : 'CHANGED'}: ${file}`);
  return !ok;
});
if (failed.length) {
  console.error(`${failed.length} of ${cases.length} changed in the blocks: ${failed.map(([f]) => f).join(', ')}`);
  process.exit(1);
}
