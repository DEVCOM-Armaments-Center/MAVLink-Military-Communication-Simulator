// A Project in and out of the browser: the exported file, the import check, and the share link.
// The file is exactly the Project JSON the engine takes; the link carries it in the URL fragment,
// so it never reaches a server.
import Ajv from 'ajv/dist/2020.js';
import schema from '../project.schema.json' with { type: 'json' };
import type { Project } from './project.ts';
import { plain } from './problems.ts';

const ajv = new Ajv({ allErrors: true });
const validate = ajv.compile<Project>(schema);
// The schema's patterns, said in words.
const PATTERNS: Record<string, string> = {
  '^[ -~]*$': 'must use only printable ASCII characters',
  '^[a-z][a-z0-9-]*$': 'must start with a lowercase letter and contain only lowercase letters, digits and hyphens',
};

/** Schema errors of a Project-shaped value, each at its JSON Pointer; empty when valid. */
export function schemaErrors(value: unknown): { path: string; message: string }[] {
  // The schema's one `not` keeps the id router for the Router.
  return validate(value) ? [] : validate.errors!.map((e) => ({ path: e.instancePath, message: e.keyword === 'not' ? 'must not be router. This ID is for the Router' : PATTERNS[e.params.pattern] ?? e.message ?? 'is not valid' }));
}

/** A run cannot go back in time: each operator action and Connector Fault of a valid Project is at or after the one above it. */
export function timeOrderErrors(project: Project): { path: string; message: string }[] {
  return (project.scenarios ?? []).flatMap((s, i) => (['actions', 'faults'] as const).flatMap((key) => (s[key] ?? []).flatMap((x, j, all) =>
    j && x.atMs < all[j - 1].atMs ? [{ path: `/scenarios/${i}/${key}/${j}`, message: `the block at ${x.atMs / 1000} s is before the block above it at ${all[j - 1].atMs / 1000} s. The run cannot go back in time. Put the blocks in time order` }] : [])));
}

/** Reads a Project file; anything that is not a valid Project is refused with the reasons. */
export function parseProject(text: string): { project: Project } | { errors: string[] } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return { errors: ['This file is not a Project file. Its text is not JSON.'] };
  }
  const errors = schemaErrors(value).map((e) => plain(e, value));
  return errors.length ? { errors } : { project: value as Project };
}

export const exportProject = (project: Project) => `${JSON.stringify(project, null, 2)}\n`;

const base64url = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unbase64url = (data: string) => Uint8Array.from(atob(data.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const through = async (bytes: Uint8Array, stream: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream)).arrayBuffer());

/** The link fragment that carries `project`: its JSON, deflated, in base64url after `z.`, which a plain link's base64url never holds. */
export async function shareFragment(project: Project): Promise<string> {
  const packed = await through(new TextEncoder().encode(JSON.stringify(project)), new CompressionStream('deflate-raw'));
  return `#project=z.${base64url(packed)}`;
}

/** What a URL fragment asks to open: a Project carried in the link, the address of a Project file elsewhere, or a built-in Example and Scenario by name. Reads plain links too. */
export async function readFragment(hash: string): Promise<{ project: Project } | { errors: string[] } | { url: string } | { example: string; scenario?: string } | undefined> {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const url = params.get('url');
  if (url) return { url };
  const example = params.get('example');
  if (example) return { example, scenario: params.get('scenario') ?? undefined };
  const data = params.get('project');
  if (!data) return undefined;
  try {
    const bytes = data.startsWith('z.') ? await through(unbase64url(data.slice(2)), new DecompressionStream('deflate-raw')) : unbase64url(data);
    return parseProject(new TextDecoder().decode(bytes));
  } catch {
    return { errors: ['The link is damaged. The simulator cannot decode its Project.'] };
  }
}
