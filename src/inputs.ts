// A typed input for a profile action or property write, built from its schema: one labelled
// field per property, with its range and unit, so the visitor never types JSON.
import { el } from './dom.ts';

type Schema = Record<string, any>;

/** "0 to 0.5", "above 0, up to 0.1", with the unit after it. */
export function range(s: Schema): string {
  const low = s.exclusiveMinimum !== undefined ? `above ${s.exclusiveMinimum}` : s.minimum !== undefined ? `${s.minimum}` : '';
  const high = s.exclusiveMaximum !== undefined ? `below ${s.exclusiveMaximum}` : s.maximum !== undefined ? `${s.maximum}` : '';
  const span = low && high ? (s.exclusiveMinimum !== undefined || s.exclusiveMaximum !== undefined ? `${low}, up to ${high}` : `${low} to ${high}`) : low ? (s.exclusiveMinimum !== undefined ? low : `at least ${low}`) : high ? `up to ${high}` : '';
  const unit = s.units ?? s.unit;
  return [span, unit].filter(Boolean).join(' ');
}

/** One control for a value of schema `s`; `read` returns its value, or undefined when left empty. */
function control(name: string, s: Schema): { node: HTMLElement; read(): unknown } {
  const type = s.type ?? s.valueType;
  const hint = range(s);
  const label = (input: HTMLElement) => el('label', { className: 'input' }, el('span', {}, name, ...(hint ? [el('span', { className: 'muted', textContent: ` (${hint})` })] : [])), input);
  if (s.enum) {
    const select = el('select', {}, ...s.enum.map((v: unknown) => el('option', { value: JSON.stringify(v), textContent: String(v) })));
    return { node: label(select), read: () => JSON.parse(select.value) };
  }
  if (type === 'boolean') {
    const box = el('input', { type: 'checkbox' });
    return { node: el('label', { className: 'input' }, box, ` ${name}`), read: () => box.checked };
  }
  if (type === 'number' || type === 'integer') {
    const input = el('input', { type: 'number', step: type === 'integer' ? '1' : 'any', required: true });
    if (s.minimum !== undefined) input.min = String(s.minimum);
    if (s.maximum !== undefined) input.max = String(s.maximum);
    return { node: label(input), read: () => (input.value === '' ? undefined : Number(input.value)) };
  }
  if (type === 'string') {
    const input = el('input', { type: 'text' });
    return { node: label(input), read: () => (input.value === '' ? undefined : input.value) };
  }
  // Any other shape: its JSON, starting from an empty skeleton.
  const area = el('input', { type: 'text', value: type === 'array' ? '[]' : type === 'object' ? '{}' : '' });
  return { node: label(area), read: () => (area.value.trim() === '' ? undefined : JSON.parse(area.value)) };
}

/** The fields for an input of schema `s`, and a reader for the value they hold. */
export function schemaInput(name: string, s: Schema): { nodes: HTMLElement[]; read(): unknown } {
  if (s.type === 'object' && s.properties) {
    const parts = Object.entries(s.properties as Record<string, Schema>).map(([k, ps]) => [k, control(k, ps)] as const);
    return {
      nodes: parts.map(([, c]) => c.node),
      read: () => Object.fromEntries(parts.map(([k, c]) => [k, c.read()]).filter(([, v]) => v !== undefined)),
    };
  }
  const c = control(name, s);
  return { nodes: [c.node], read: c.read };
}
