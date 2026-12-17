// CI check: the generated library agrees with the vendored release.
// Every message ID, name, CRC_EXTRA and maximum length must match the release wire table,
// and the library's other messages must be exactly development.xml at the manifest's
// mavlink pin. Usage: node scripts/check-library.mjs [path/to/v2.0.js]
// DEVELOPMENT_XML=<file> reads development.xml from disk instead of fetching it.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const release = (name) => JSON.parse(readFileSync(new URL(`../release/${name}`, import.meta.url)));
const wire = release('mavlink-m-0.0.0-wire.json');
const manifest = release('mavlink-m-0.0.0-manifest.json');

// Load the library the way Node would, with the ES-module jspack beside it.
const file = resolve(process.argv[2] ?? new URL('../mavlink/v2.0.js', import.meta.url).pathname);
const { default: JSPack } = await import(pathToFileURL(resolve(file, '../local_modules/jspack/jspack.js')));
const jspack = (globalThis.jspack = new JSPack());
const module = { exports: {} };
// v2.0.js is a non-strict CommonJS script that assigns undeclared globals: run it as a function.
vm.runInThisContext(`(function (require, module) {${readFileSync(file, 'utf8')}\n})`, { filename: file })(
  createRequire(file), module);
const { mavlink20 } = module.exports;

const library = new Map(Object.entries(mavlink20.map).map(([id, e]) => {
  const m = new e.type();
  return [+id, { name: m._name, crc_extra: e.crc_extra, max_length: jspack.CalcLength(e.format), fields: m.fieldnames }];
}));

const xmlUrl = `https://raw.githubusercontent.com/mavlink/mavlink/${manifest.pins.mavlink}/message_definitions/v1.0/development.xml`;
const xml = process.env.DEVELOPMENT_XML
  ? readFileSync(process.env.DEVELOPMENT_XML, 'utf8')
  : await fetch(xmlUrl).then((r) => { if (!r.ok) throw new Error(`${xmlUrl}: HTTP ${r.status}`); return r.text(); });
const development = parseMessages(xml);

const errors = [];
const compare = (id, want, keys) => {
  const got = library.get(id);
  if (!got) return errors.push(`${want.name} (${id}): missing from the library`);
  for (const k of keys) {
    if (String(got[k]) !== String(want[k])) errors.push(`${want.name} (${id}): ${k} is ${got[k]} in the library, ${want[k]} expected`);
  }
};
for (const m of wire.messages) compare(m.id, m, ['name', 'crc_extra', 'max_length']);
for (const m of development) compare(m.id, m, ['name', 'crc_extra', 'max_length', 'fields']);
const known = new Set([...wire.messages, ...development].map((m) => m.id));
for (const [id, m] of library) if (!known.has(id)) errors.push(`${m.name} (${id}): in the library but not in the release or development.xml`);

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`ok: ${wire.messages.length} release messages and ${development.length} development messages agree`);

// The wire facts of each <message> in a MAVLink XML file, computed as mavgen does.
// shortcut: regex parsing, fine for mavlink's machine-checked XML; use an XML parser if it ever breaks.
function parseMessages(text) {
  const size = { char: 1, int8_t: 1, uint8_t: 1, int16_t: 2, uint16_t: 2, int32_t: 4, uint32_t: 4, float: 4, int64_t: 8, uint64_t: 8, double: 8 };
  const bytes = (s) => Array.from(s, (c) => c.charCodeAt(0));
  const attr = (tag, name) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
  return [...text.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<message\b([^>]*)>([\s\S]*?)<\/message>/g)].map(([, head, body]) => {
    const name = attr(head, 'name');
    const [base, ext = ''] = body.split(/<extensions\s*\/>/);
    const fields = (part) => [...part.matchAll(/<field\b[^>]*>/g)].map(([tag]) => {
      const [, type, len] = attr(tag, 'type').replace('_mavlink_version', '').match(/^(\w+)(?:\[(\d+)\])?$/);
      return { type, name: attr(tag, 'name'), len: len ? +len : 0, wire: size[type] * (len ? +len : 1) };
    });
    const baseFields = fields(base);
    const extFields = fields(ext);
    // Base fields go on the wire largest type first (a stable sort); CRC_EXTRA covers only them.
    const ordered = [...baseFields].sort((a, b) => size[b.type] - size[a.type]);
    let crc = mavlink20.x25Crc(bytes(`${name} `));
    for (const f of ordered) {
      crc = mavlink20.x25Crc(bytes(`${f.type} ${f.name} `), crc);
      if (f.len) crc = mavlink20.x25Crc([f.len], crc);
    }
    return {
      id: +attr(head, 'id'), name,
      crc_extra: (crc & 0xff) ^ (crc >> 8),
      max_length: [...baseFields, ...extFields].reduce((n, f) => n + f.wire, 0),
      fields: [...baseFields, ...extFields].map((f) => f.name),
    };
  });
}
