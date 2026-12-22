// The Project editor: forms generated from project.schema.json, so a field added to the schema
// gets a control with no change here. Enums become selects, enum arrays checkboxes, object
// arrays lists with Add and Remove, enum-keyed maps a checkbox per key; any other shape falls
// back to a JSON text box. It edits the Project in place and reports each change.
import { el } from './dom.ts';
import { range } from './inputs.ts';

type Schema = Record<string, any>;

const words = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().replace(/\bid\b/g, 'ID').replace(/\btimesync\b/g, 'TIMESYNC').replace(/\bmavlink ftp\b/g, 'MAVLink FTP').replace(/ ms$/, ' (ms)');
const title = (k: string) => words(k).replace(/^./, (c) => c.toUpperCase());
/** The prefix every enum entry shares, up to its last underscore: PAYLOAD_CATEGORY_ for categories. */
const prefix = (values: string[]) => {
  let p = values[0] ?? '';
  for (const v of values) while (!v.startsWith(p)) p = p.slice(0, -1);
  return p.slice(0, p.lastIndexOf('_') + 1);
};

/**
 * Renders the form for `value` (edited in place). `changed(true)` means items were added or
 * removed and the caller should render the form again; `changed(false)` means a value changed.
 */
export function projectForm(root: Schema, value: Record<string, unknown>, changed: (structural: boolean) => void, label = 'Project') {
  const resolve = (s: Schema): Schema => {
    if (!s.$ref) return s;
    const { $ref, ...rest } = s;
    const name = $ref.split('/').pop();
    return { noun: words(name), ...resolve(root.$defs[name]), ...rest };
  };

  /** A new value for a schema: its required parts, with integers numbered after their siblings'. */
  const blank = (sIn: Schema, siblings: any[] = []): any => {
    const s = resolve(sIn);
    if ('const' in s) return s.const;
    if (s.enum) return s.enum[0];
    if (s.type === 'integer' || s.type === 'number') {
      const used = siblings.filter((v) => typeof v === 'number');
      return used.length ? Math.max(...used) + 1 : (s.minimum ?? 0);
    }
    if (s.type === 'string') return '';
    if (s.type === 'boolean') return false;
    if (s.type === 'array') return Array.from({ length: s.minItems ?? 0 }, () => blank(s.items));
    if (s.type === 'object') return Object.fromEntries((s.required ?? []).filter((k: string) => s.properties?.[k]).map((k: string) => [k, blank(s.properties[k], siblings.map((o) => o?.[k]))]));
    return null;
  };

  const put = (holder: any, key: string | number, v: unknown) => {
    if (v === undefined) delete holder[key];
    else holder[key] = v;
  };
  /** Where the schema errors at `path` are shown. */
  const errorAt = (path: string) => {
    const e = el('span', { className: 'error' });
    e.dataset.path = path;
    return e;
  };
  // A field's description shows while the field has focus; screen readers get it as the control's description.
  let hints = 0;
  const hint = (s: Schema) => (s.description ? [el('small', { className: 'hint', id: `hint-${++hints}` }, s.description)] : []);
  const field = (path: string, label: string, control: HTMLElement, s: Schema) => {
    const h = hint(s);
    if (h.length) control.setAttribute('aria-describedby', h[0].id);
    return el('div', { className: 'field' }, el('label', {}, `${label} `, control), ...h, errorAt(path));
  };

  function node(sIn: Schema, holder: any, key: string | number, path: string, label: string, required: boolean, siblings: any[] = []): Node | null {
    const s = resolve(sIn);
    const v = holder[key] ?? s.default; // an absent field shows the default it stands for
    if ('const' in s) return null; // fixed by the schema: nothing to choose
    if (s.enum) {
      const p = prefix(s.enum);
      const select = el('select', {}, ...(required || s.default !== undefined ? [] : [el('option', { value: '', textContent: '(none)' })]),
        ...s.enum.map((e: string) => el('option', { value: e, textContent: e.slice(p.length), selected: e === v })));
      select.onchange = () => { put(holder, key, select.value || undefined); changed(false); };
      return field(path, label, select, s);
    }
    if (s.type === 'integer' || s.type === 'number') {
      const input = el('input', { type: 'number', value: v ?? '', step: s.type === 'integer' ? '1' : 'any' });
      if (s.minimum !== undefined) input.min = s.minimum;
      if (s.maximum !== undefined) input.max = s.maximum;
      input.oninput = () => { put(holder, key, input.value === '' ? (required ? null : undefined) : Number(input.value)); changed(false); };
      return field(path, range(s) ? `${label} (${range(s)})` : label, input, s);
    }
    if (s.type === 'string') {
      const input = el('input', { type: 'text', value: v ?? '' });
      if (s.maxLength) input.maxLength = s.maxLength;
      input.oninput = () => { put(holder, key, input.value === '' && !required ? undefined : input.value); changed(false); };
      return field(path, label, input, s);
    }
    if (s.type === 'boolean') {
      const box = el('input', { type: 'checkbox', checked: !!v });
      box.onchange = () => { put(holder, key, box.checked); changed(false); };
      return field(path, label, box, s);
    }
    const items = s.items && resolve(s.items);
    if (s.type === 'array' && items?.enum) {
      const p = prefix(items.enum);
      return el('fieldset', { className: 'flags' }, el('legend', { textContent: label }), ...hint(s),
        ...items.enum.map((e: string) => {
          const box = el('input', { type: 'checkbox', checked: (v ?? []).includes(e) });
          box.onchange = () => {
            const set = new Set(holder[key] ?? []);
            box.checked ? set.add(e) : set.delete(e);
            put(holder, key, items.enum.filter((x: string) => set.has(x))); // keep the schema's order
            changed(false);
          };
          return el('label', {}, box, ` ${e.slice(p.length)}`);
        }),
        errorAt(path));
    }
    // A list of named choices that may also hold other entries (an inhibition's prevents): a checkbox per
    // choice, and the other entries, if any, as JSON beside them.
    const choices = s.type === 'array' && items?.anyOf?.find((b: Schema) => b.enum)?.enum;
    if (choices) {
      const list: unknown[] = v ?? [];
      const write = (picked: unknown[], others: unknown[]) => {
        const next = [...choices.filter((c: unknown) => picked.includes(c)), ...others];
        put(holder, key, next.length || required ? next : undefined);
        changed(false);
      };
      const picked = () => [...set.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].filter((b) => b.checked).map((b) => b.value);
      let others = list.filter((x) => !choices.includes(x));
      const area = el('textarea', { rows: 2, value: others.length ? JSON.stringify(others) : '' });
      area.oninput = () => {
        try {
          const parsed = area.value.trim() === '' ? [] : JSON.parse(area.value);
          if (!Array.isArray(parsed)) throw new Error();
          others = parsed;
          area.setCustomValidity('');
          write(picked(), others);
        } catch {
          area.setCustomValidity('A JSON list, for example [{"action": 1}]');
        }
        area.reportValidity();
      };
      const set: HTMLFieldSetElement = el('fieldset', { className: 'flags' }, el('legend', { textContent: label }), ...hint(s),
        ...choices.map((c: string) => {
          const box = el('input', { type: 'checkbox', value: c, checked: list.includes(c) });
          box.onchange = () => write(picked(), others);
          return el('label', {}, box, ` ${c}`);
        }),
        el('div', { className: 'field' }, el('label', {}, 'Profile entries (JSON) ', area)),
        errorAt(path));
      return set;
    }
    if (s.type === 'array' && items?.type === 'object') {
      const list: any[] = v ?? [];
      const noun = items.noun ?? words(label).replace(/s$/, '');
      const set = el('fieldset', { className: 'list' }, el('legend', { textContent: label }), ...hint(s), errorAt(path));
      list.forEach((item, i) => {
        const name = item?.label ?? item?.name ?? '';
        const remove = el('button', { type: 'button', textContent: `Remove ${noun}`, disabled: list.length <= (s.minItems ?? 0) });
        remove.onclick = () => { list.splice(i, 1); changed(true); };
        const inner = node(items, list, i, `${path}/${i}`, `${title(noun)} ${i + 1}${name ? `: ${name}` : ''}`, true, list) as HTMLElement;
        inner.querySelector('legend')!.after(remove);
        set.append(inner);
      });
      if (list.length < (s.maxItems ?? Infinity)) {
        const add = el('button', { type: 'button', textContent: `Add ${noun}` });
        add.onclick = () => { list.push(blank(items, list)); put(holder, key, list); changed(true); };
        set.append(add);
      }
      return set;
    }
    if (s.type === 'object' && s.properties) {
      if (v === undefined) {
        const add = el('button', { type: 'button', textContent: `Add ${words(label)}` });
        add.onclick = () => { put(holder, key, blank(s, siblings.map((o) => o?.[key]))); changed(true); };
        return el('div', { className: 'field' }, add, ...hint(s));
      }
      const req = new Set<string>(s.required ?? []);
      const controls = Object.entries(s.properties as Record<string, Schema>).filter(([k]) => k !== '$schema')
        .map(([k, ps]) => node(ps, v, k, `${path}/${k}`, title(k), req.has(k), siblings.map((o) => o?.[k]).filter(Boolean)))
        .filter((n): n is Node => !!n);
      if (!controls.length) return null; // every part is fixed, as the direct Connector is
      return el('fieldset', {}, el('legend', { textContent: label }), errorAt(path), ...controls);
    }
    const keys = s.propertyNames && resolve(s.propertyNames).enum;
    if (s.type === 'object' && keys && s.additionalProperties) {
      const p = prefix(keys);
      return el('fieldset', { className: 'map' }, el('legend', { textContent: label }), ...hint(s),
        ...keys.map((k: string) => {
          const box = el('input', { type: 'checkbox', checked: v?.[k] !== undefined });
          box.onchange = () => {
            const map = holder[key] ?? {};
            put(map, k, box.checked ? blank(s.additionalProperties) : undefined);
            put(holder, key, Object.keys(map).length ? map : undefined);
            changed(true);
          };
          const entry = v?.[k] === undefined ? null : node(s.additionalProperties, v, k, `${path}/${k}`, k.slice(p.length), true);
          return el('div', { className: 'entry' }, el('label', {}, box, ` ${k.slice(p.length)}`), ...(entry ? [entry] : []));
        }));
    }
    // Any other shape: edit its JSON directly.
    const area = el('textarea', { rows: 4, value: v === undefined ? '' : JSON.stringify(v, null, 2) });
    area.oninput = () => {
      try {
        put(holder, key, area.value.trim() === '' ? undefined : JSON.parse(area.value));
        area.setCustomValidity('');
        changed(false);
      } catch {
        area.setCustomValidity('Not valid JSON');
      }
      area.reportValidity();
    };
    return field(path, `${label} (JSON)`, area, s);
  }

  const form = el('div', { className: 'project-form' });
  const holder = { project: value };
  form.append(node({ ...root, description: undefined }, holder, 'project', '', label, true)!);

  /** Shows each schema error at its field; the ones with no field are returned. */
  const showErrors = (errors: { path: string; message: string }[]) => {
    for (const e of form.querySelectorAll<HTMLElement>('.error')) e.textContent = '';
    for (const e of form.querySelectorAll('[aria-invalid]')) e.removeAttribute('aria-invalid');
    return errors.filter(({ path, message }) => {
      const at = [...form.querySelectorAll<HTMLElement>('.error')].find((e) => e.dataset.path === path);
      if (!at) return true;
      at.textContent = at.textContent ? `${at.textContent}; ${message}` : message;
      at.closest('.field')?.querySelector('input, select, textarea')?.setAttribute('aria-invalid', 'true');
      return false;
    });
  };
  return { form, showErrors };
}
