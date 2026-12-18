// Why a Project cannot run, in plain sentences, each at the editor step that fixes it. The
// schema's errors arrive as validator text at a JSON Pointer; the visitor reads neither.
import type { Project } from './project.ts';

export interface Problem { path: string; message: string }

/** The step whose blocks hold the object at a JSON Pointer. */
export const stepOf = (path: string) =>
  /^\/(payloadManagers\/\d+\/payloads|deviceBehaviours)/.test(path) ? 2 : /^\/(clients|connector|router|landedState|operatorControl)/.test(path) ? 3 : /^\/scenarios/.test(path) ? 4 : 1;

const words = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().replace(/\bid\b/g, 'ID');
const NOUN: Record<string, string> = { payloadManagers: 'Payload Manager', payloads: 'Payload', functions: 'Function', clients: 'Client', scenarios: 'Scenario', deviceBehaviours: 'Device' };
const LIST: Record<string, string> = { payloadManagers: 'the Project', clients: 'the Project', payloads: '', functions: '' };

/** The object at `path`, by the names the visitor gave: Payload Manager "Winch", Payload 2. */
export function where(path: string, project: unknown): string {
  const parts = path.split('/').slice(1);
  let at: any = project;
  const names: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const k = parts[i];
    at = at?.[k];
    if (NOUN[k] && /^\d+$/.test(parts[i + 1] ?? '')) {
      const n = +parts[++i];
      at = at?.[n];
      const name = at?.name ?? at?.label;
      names.push(name ? `${NOUN[k]} “${name}”` : `${NOUN[k]} ${n + 1}`);
    }
  }
  return names.join(', ') || 'The Project';
}

/** A problem as one sentence that says what to do. */
export function plain({ path, message }: Problem, project: unknown): string {
  const key = path.split('/').pop()!;
  const owner = where(path, project);
  const fewer = message.match(/^must NOT have fewer than (\d+) items?$/);
  if (fewer && key in NOUN) {
    const into = key in LIST && LIST[key] ? LIST[key] : owner;
    return `Add at least ${fewer[1] === '1' ? 'one' : fewer[1]} ${NOUN[key]} to ${into === 'The Project' ? 'the Project' : into}.`;
  }
  const required = message.match(/^must have required property '(.+)'$/);
  if (required) return `${owner}: set its ${words(required[1])}.`;
  const field = /^\d+$/.test(key) || key === '' || key in NOUN ? '' : `${words(key)} `;
  const said = message
    .replace(/^must be >= (\S+)$/, 'must be at least $1')
    .replace(/^must be <= (\S+)$/, 'must be at most $1')
    .replace(/^must be > (\S+)$/, 'must be above $1')
    .replace(/^must NOT have fewer than (\d+) items?$/, 'needs at least $1')
    .replace(/^must NOT have more than (\d+) items?$/, 'can hold at most $1')
    .replace(/^must NOT have fewer than (\d+) characters?$/, 'must not be empty')
    .replace(/^must be equal to one of the allowed values$/, 'is not one of the allowed values')
    .replace(/^must be (string|integer|number|boolean|array|object)$/, 'has the wrong kind of value');
  return `${owner}: ${field}${said}.`.replace(/\.\.$/, '.');
}

/** The problems, the current step's first; each keeps its order otherwise. */
export const byStep = <T extends Problem>(problems: T[], step: number) =>
  [...problems.filter((p) => stepOf(p.path) === step), ...problems.filter((p) => stepOf(p.path) !== step)];
