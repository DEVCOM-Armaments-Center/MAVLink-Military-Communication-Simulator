// A Project in and out of the browser: the exported file, the import check, and the share link.
// The file is exactly the Project JSON the engine takes; the link carries it in the URL fragment,
// so it never reaches a server.
import Ajv from 'ajv/dist/2020.js';
import schema from '../project.schema.json' with { type: 'json' };
import type { Project } from './project.ts';

const ajv = new Ajv({ allErrors: true });
const validate = ajv.compile<Project>(schema);
// The schema's patterns, said in words.
const PATTERNS: Record<string, string> = {
  '^[ -~]*$': 'must use printable ASCII characters only',
  '^[a-z][a-z0-9-]*$': 'must start with a lowercase letter and hold only lowercase letters, digits and hyphens',
};

/** Schema errors of a Project-shaped value, each at its JSON Pointer; empty when valid. */
export function schemaErrors(value: unknown): { path: string; message: string }[] {
  // The schema's one `not` keeps the id router for the Router.
  return validate(value) ? [] : validate.errors!.map((e) => ({ path: e.instancePath, message: e.keyword === 'not' ? 'must not be router, which names the Router' : PATTERNS[e.params.pattern] ?? e.message ?? 'invalid' }));
}

/** Reads a Project file; anything that is not a valid Project is refused with the reasons. */
export function parseProject(text: string): { project: Project } | { errors: string[] } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return { errors: [`Not JSON: ${(e as Error).message}`] };
  }
  const errors = schemaErrors(value).map((e) => `${e.path || '(project)'}: ${e.message}`);
  return errors.length ? { errors } : { project: value as Project };
}

export const exportProject = (project: Project) => `${JSON.stringify(project, null, 2)}\n`;

// shortcut: the link holds uncompressed JSON in base64url; compress it if links grow past what chat tools accept.
export function shareFragment(project: Project): string {
  const bytes = new TextEncoder().encode(JSON.stringify(project));
  const b64 = btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
  return `#project=${b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

/** What a URL fragment asks to open: a Project carried in the link, the address of a Project file elsewhere, or a built-in Example and Scenario by name. */
export function readFragment(hash: string): { project: Project } | { errors: string[] } | { url: string } | { example: string; scenario?: string } | undefined {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const url = params.get('url');
  if (url) return { url };
  const example = params.get('example');
  if (example) return { example, scenario: params.get('scenario') ?? undefined };
  const data = params.get('project');
  if (!data) return undefined;
  try {
    const bin = atob(data.replace(/-/g, '+').replace(/_/g, '/'));
    return parseProject(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  } catch {
    return { errors: ['The link is damaged: its Project could not be decoded.'] };
  }
}
