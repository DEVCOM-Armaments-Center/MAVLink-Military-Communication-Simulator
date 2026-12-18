// What each Client believes about each Function, and the requests the visitor can make from it.
import type { ManagerBelief } from './client.ts';
import type { Result } from './engine.ts';
import type { ClientAction, Project } from './project.ts';
import { componentKey } from './codec.ts';
import { el } from './dom.ts';
import { MESSAGES, PM } from './rules.ts';
import { schemaInput } from './inputs.ts';
import { profileKey } from './profiles.ts';

type Untimed<T> = T extends unknown ? Omit<T, 'atMs'> : never;
export type Operation = Untimed<ClientAction>;
type Item = (key: string, label: (string | Node)[], build: () => (string | Node)[], live?: boolean) => HTMLLIElement;

export interface BeliefsContext {
  project(): Project;
  result(): Result;
  /** The visitor acts as a Client's operator, at the playhead. */
  operate(action: Operation): void;
  item: Item;
  /** What the last action is waiting for, while the run is paused before it. */
  queued(): string | null;
}

// What each Client believes about each Function, beside the requests it can make.
const VERBS: Record<string, [string, string]> = {
  ARM: ['PAYLOAD_OPERATION_ARM', 'Arm'], DISARM: ['PAYLOAD_OPERATION_DISARM', 'Disarm'],
  ACTIVATE: ['PAYLOAD_OPERATION_ACTIVATE', 'Activate'], DEACTIVATE: ['PAYLOAD_OPERATION_DEACTIVATE', 'Deactivate'],
  RESET: ['PAYLOAD_OPERATION_RESET', 'Reset'], SELF_TEST: ['PAYLOAD_OPERATION_RUN_SELF_TEST', 'Run self-test'],
};
const FLAGS_RULE = `${MESSAGES}#PAYLOAD_CAPABILITY_FLAGS`;
const MANIFEST_RULE = `${PM}#versions`;
const freshChip = (f: string) => el('span', { className: `chip ${f === 'current' ? 'good' : 'bad'}`, textContent: f });
/** The beliefs panel and a Function's detail, over the run `ctx` gives. */
export function beliefsView(ctx: BeliefsContext) {
  let beliefsNow: Record<string, any> = {};
    /** A Payload Manager's name, by the `system/component` a Client knows it by. */
    const managerOf = (key: string) => ctx.project().payloadManagers.find((m) => componentKey(m.systemId, m.componentId) === key);
    const managerId = (key: string) => managerOf(key)?.id;
    const managerName = (key: string) => managerOf(key)?.name ?? `manager ${key}`;
    const operate = ctx.operate;
    const item = ctx.item;

  /** Each Client: a line per Function with its state and freshness; selecting one opens its full belief and its requests. */
  function render(beliefs: Record<string, any>) {
    beliefsNow = beliefs;
    const sections = ctx.result().parties.filter((p) => p.role === 'Client').map((c) => {
      const managers = Object.entries(beliefs[c.id] ?? {}) as [string, ManagerBelief][];
      const body: Node[] = [el('h3', { textContent: c.name })];
      if (!managers.some(([, m]) => Object.keys(m.functions).length)) body.push(el('p', { className: 'small muted', textContent: 'The Client has not found a Function.' }));
      for (const [key, m] of managers) {
        if (m.noReturnPath) {
          // The Client tells its operator and offers each stop; only the operator's choice sends one.
          body.push(el('div', { className: 'alert small' },
            el('strong', { textContent: `No message from ${managerName(key)} for ${(m.noReturnPath.silentForMs / 1000).toFixed(1)} s. ` }),
            'The simulator shows this alert after 3 s. The specification does not give a time. ',
            m.noReturnPath.offers.length ? 'These Functions were not safe in their last report. Select the Functions to stop:' : 'No Function had a "not safe" state in its last report.',
            el('br'),
            ...m.noReturnPath.offers.map((o) => {
              const [payloadId, functionId] = o.function.split('/').map(Number);
              return el('button', { type: 'button', textContent: `${o.operation === 'DISARM' ? 'Disarm' : 'Deactivate'} function ${o.function} (instance ${o.instanceEpoch})`, onclick: () => operate({ client: c.id, manager: managerId(key), operation: `PAYLOAD_OPERATION_${o.operation}`, payloadId, functionId }) });
            })));
        }
        // NOT_IN_CONTROL is shown to the operator, who alone chooses whether to request control (GP #operator-control).
        const refused = Object.entries(m.requests).filter(([, r]) => r.result === 'NOT_IN_CONTROL').map(([id]) => id);
        const system = ctx.project().clients.find((p) => p.id === c.id)?.systemId;
        if (refused.length && m.control?.gcsMain !== system) {
          body.push(el('div', { className: 'alert small' },
            el('strong', { textContent: `This Client does not control ${managerName(key)}. The Payload Manager rejected request ${refused.join(', ')} with NOT_IN_CONTROL. ` }),
            m.control?.request === 'SENT' ? 'The Client sent a control request. The Client waits for the answer.' : 'The Client sends nothing until you select an action.', el('br'),
            ...(m.control?.request === 'SENT' ? [] : [el('button', { type: 'button', textContent: 'Request control', onclick: () => operate({ client: c.id, manager: managerId(key), control: 'request' }) })])));
        }
        const list = el('ul', { className: 'items' });
        for (const [fk, f] of Object.entries(m.functions)) {
          const s = f.state as any;
          list.append(item(`function ${c.id} ${key} ${fk}`, [
            el('span', {}, `${f.payloadLabel}: ${f.functionLabel} `),
            el('span', { className: 'chip', textContent: s.freshness === 'missing' ? 'no report' : s.activationState }), ' ',
            ...(s.freshness === 'missing' ? [] : [freshChip(s.freshness), ' ']),
            ...(s.keptInView ? [el('span', { className: 'chip warn', textContent: `last known: ${s.keptInView.activationState}` }), ' '] : []),
            ...(s.attention && s.attention !== 'none' ? [el('span', { className: 'chip bad', textContent: 'attention' })] : []),
            ...(s.caution && s.caution !== 'none' ? [el('span', { className: 'chip warn', textContent: 'caution' })] : []),
            // Only every listed record reporting a current CLEAR, under a held lease, is all clear; missing or stale never is.
            ...(f.inhibitions ? [' ', el('span', { className: `chip ${f.inhibitions.allClear ? 'good' : 'warn'}`, textContent: f.inhibitions.allClear ? 'inhibitions clear' : 'inhibitions not clear' })] : []),
          ], () => functionDetail(c.id, c.name, key, fk), true));
        }
        body.push(el('p', { className: 'small muted' }, `${managerName(key)} · time basis `,
          el('span', { className: `chip ${m.time === 'no usable basis' ? 'bad' : 'good'}`, textContent: m.time }),
          ...Object.entries(m.pendingEpochs ?? {}).map(([payloadId, epoch]) => el('span', { className: 'chip warn', textContent: `payload ${payloadId}: epoch ${epoch} not confirmed` })),
          ...(m.manifest === 'unsupported' ? [' ', el('span', { className: 'chip warn', textContent: 'manifest not supported' })] : []),
          ...(m.control ? [' ', el('span', { className: `chip ${m.control.gcsMain === system ? 'good' : 'warn'}`, textContent: m.control.gcsMain === system ? 'in control' : m.control.gcsMain ? `GCS ${m.control.gcsMain} in control` : 'no GCS in control' })] : [])), list);
      }
      return el('section', {}, ...body);
    });
    return sections;
  }

  /** One Function as a Client believes it now, with the requests the visitor can make from that Client. */
  function functionDetail(clientId: string, clientName: string, key: string, fk: string): (string | Node)[] {
    const m = beliefsNow[clientId]?.[key] as ManagerBelief | undefined;
    const f = m?.functions[fk];
    if (!m || !f) return [el('p', { className: 'small muted', textContent: `${clientName} has not found this Function at this time in the run.` })];
    const s = f.state as any;
    const [payloadId, functionId] = fk.split('/').map(Number);
    const limited = m.manifest === 'unsupported';
    const facts: [string, string | Node][] = [
      ['Seen by', clientName], ['Function', `payload ${payloadId}, function ${functionId} on ${managerName(key)}`],
      ['State', s.freshness === 'missing' ? 'No report' : s.activationState],
      ...(s.freshness === 'missing' ? [] : [['Report', freshChip(s.freshness)] as [string, Node]]),
      ...(s.availability ? [['Availability', `${s.availability}, ${s.health}`], ['Changed by', `${s.changeSource}${s.changeRequester === 'none' ? '' : ` ${s.changeRequester}`}`]] as [string, string][] : []),
      ...(s.keptInView ? [['Last known state', `${s.keptInView.activationState}, not current (${s.keptInView.freshness})`]] as [string, string][] : []),
      ['Time basis', m.time === 'no usable basis' ? 'no usable basis. The age of the reports is unknown. The Client can stamp only a stop.' : m.time],
    ];
    // PAYLOAD_RESOURCE is its own observation, with its own freshness; only a current report shows a unit as available.
    const u = f.resource;
    if (u) facts.push(['Units', u.freshness === 'missing' ? 'No report' : el('span', {}, `${u.remaining} of ${u.capacity} left, ${u.resourceState}, replenishment ${u.replenishmentEpoch} `, freshChip(u.freshness),
      u.resourceState === 'AVAILABLE' && !u.available ? ' availability now unknown' : '')]);
    // Each inhibition and measurement, against the catalogue inventory.
    const recordLine = (id: string, r: Record<string, any>, what: string) =>
      el('div', {}, `${id}${r.label ? ` ${r.label}` : ''}: ${what}${what ? ' ' : ''}`, r.freshness === 'current' ? freshChip('current') : el('span', { className: 'chip bad', textContent: r.freshness }),
        ...(r.unrecognised ? [' ', el('span', { className: 'chip warn', textContent: 'unrecognised' })] : []));
    const inh = f.inhibitions;
    if (inh) facts.push(['Inhibitions', inh.inventory === 'unknown' && !Object.keys(inh.records).length ? 'The inventory is unknown. There is no current catalogue.' : el('div', {},
      ...Object.entries(inh.records).map(([id, r]) => recordLine(id, r, r.state ? `${r.state}${r.reason && r.reason !== 'UNKNOWN' ? ` (${r.reason})` : ''}${r.countdown !== undefined && r.state !== 'CLEAR' ? `, ${r.countdown} left` : ''}` : '')),
      el('div', { className: 'small muted', textContent: inh.allClear ? 'All expected records report CLEAR. This does not tell you that the Function is safe or ready.' : inh.inventory === 'unknown' ? 'The inventory is unknown. There is no current catalogue.' : 'One or more expected records do not report CLEAR.' }))]);
    if (f.measurements) facts.push(['Measurements', el('div', {}, ...Object.entries(f.measurements).map(([id, r]) =>
      recordLine(id, r, r.validity ? `${r.value ?? r.validity}${r.kind ? ` ${r.kind}` : ''}` : '')))]);
    // Its profile events as the Client shows them, in sequence order, and any it could not use or recover (GP #events).
    const ev = m.events;
    const mine = ev ? Object.entries(ev.bindings).filter(([k]) => k.startsWith(`${fk} `)) : [];
    if (ev && mine.length) facts.push(['Events', el('div', {},
      ...ev.shown.filter((x) => x.function === fk).map((x) => el('div', { textContent: `${x.sequence}: ${x.name} (${Object.entries(x.data).map(([k, v]) => `${k} ${v}`).join(', ')})` })),
      ...mine.filter(([, u]) => u === 'unusable').map(([k]) => el('div', {}, `${k.slice(fk.length + 1)} `, el('span', { className: 'chip bad', textContent: 'unusable' }))),
      el('div', { className: 'small muted', textContent: [ev.requested.length && `requested again: ${ev.requested.join(', ')}`, ev.lost.length && `lost: ${ev.lost.join(', ')}`,
        ev.setAside.length && `ignored, from a different instance: ${ev.setAside.join(', ')}`].filter(Boolean).join('; ') || (ev.shown.some((x) => x.function === fk) ? '' : 'There are no events.') }))]);
    // How a protective or self-activating function is shown, from its state and the vehicle's landed state.
    const flagged = [
      ...(s.attention && s.attention !== 'none' ? [el('p', { className: 'alert small' }, `Attention: ${s.attention}`)] : []),
      ...(s.caution && s.caution !== 'none' ? [el('p', { className: 'reading' }, `Caution: ${s.caution}`)] : []),
      ...(s.mayActivate ? [el('p', { className: 'small' }, 'This Function can activate without a request.')] : []),
    ];
    if (flagged.length) flagged.at(-1)!.append(' ', el('a', { href: FLAGS_RULE, textContent: 'Read the rule' }));

    // A disarm or deactivate of a protective function removes a protection: it is not a stop.
    const removes = (op: string) => f.capabilityFlags.includes('PAYLOAD_CAPABILITY_FLAGS_PROTECTIVE') && /_(DISARM|DEACTIVATE)$/.test(op);
    // Without a supported manifest a Client sends only stops, so never the disarm or deactivate of a protective function, and no query.
    const offered = limited && f.capabilityFlags.includes('PROTECTIVE') ? [] : f.capabilityFlags.split(' | ');
    const operations = offered.map((flag) => VERBS[flag.replace('PAYLOAD_CAPABILITY_FLAGS_', '')]).filter(Boolean)
      .map(([op, verb]) => el('button', { type: 'button', textContent: removes(op) ? `${verb} (removes a protection, not a stop)` : verb, onclick: () => operate({ client: clientId, manager: managerId(key), operation: op, payloadId, functionId }) }));
    const stream = (intervalUs?: number) => () => operate({ client: clientId, manager: managerId(key), command: intervalUs === undefined
      ? { name: 'MAV_CMD_REQUEST_MESSAGE', message: 'PAYLOAD_STATE', payloadId, functionId }
      : { name: 'MAV_CMD_SET_MESSAGE_INTERVAL', message: 'PAYLOAD_STATE', intervalUs, payloadId, functionId } });
    const streams = limited ? [] : [
      el('button', { type: 'button', textContent: 'Query the state', onclick: stream() }),
      el('button', { type: 'button', textContent: 'Stream every 1 s', onclick: stream(1000000) }),
      el('button', { type: 'button', textContent: 'Stream every 100 ms', onclick: stream(100000) }),
      el('button', { type: 'button', textContent: 'Remove the stream', onclick: stream(-1) }),
      ...(['INHIBIT', 'MEASUREMENT'] as const).filter((flag) => f.capabilityFlags.includes(`PAYLOAD_CAPABILITY_FLAGS_${flag}`)).map((flag) =>
        el('button', { type: 'button', textContent: `Query ${flag === 'INHIBIT' ? 'inhibitions' : 'measurements'}`, onclick: () => operate({ client: clientId, command: { name: 'MAV_CMD_REQUEST_MESSAGE', message: `PAYLOAD_${flag}`, payloadId, functionId } }) })),
    ];
    const requests = Object.entries(m.requests).filter(([, r]) => r.function === fk);
    const profile = limited ? [] : profileForms(clientId, m, key, payloadId, functionId);
    const inControl = m.control?.gcsMain === ctx.project().clients.find((p) => p.id === clientId)?.systemId;
    const outstanding = (stage: string) => !['COMPLETED', 'FAILED', 'CANCELLED', 'REJECTED', 'UNKNOWN', 'TIMED_OUT'].includes(stage);
    return [
      el('h3', { textContent: `${f.payloadLabel}: ${f.functionLabel}` }),
      el('dl', { className: 'facts' }, ...facts.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', {}, v)])),
      ...flagged,
      ...(limited ? [el('p', { className: 'reading' }, `${clientName} does not support the definition manifest of ${managerName(key)}. The Client reads only the identity, labels, stop flags and activation state of each function. The Client can send only a generic stop, and only to a function without PROTECTIVE. `, el('a', { href: MANIFEST_RULE, textContent: 'Read the rule' }))] : []),
      el('h4', { textContent: `Send from ${clientName}` }),
      ...(ctx.queued() ? [el('p', { className: 'queued small', role: 'status', textContent: ctx.queued()! })] : []),
      ...(operations.length ? [el('div', { className: 'actions' }, ...operations)] : profile.length ? [] : [el('p', { className: 'small muted', textContent: 'This Client cannot send an operation.' })]),
      ...(streams.length ? [el('div', { className: 'actions' }, ...streams)] : []),
      ...(m.control && !limited ? [el('div', { className: 'actions' }, el('button', { type: 'button', textContent: inControl ? 'Release control' : 'Request control',
        onclick: () => operate({ client: clientId, manager: managerId(key), control: inControl ? 'release' : 'request' }) }))] : []),
      ...profile,
      ...(requests.length || m.withheld?.length ? [el('h4', { textContent: 'Requests of this Client' }), el('ul', { className: 'small' },
        ...(m.withheld ?? []).map((w) => el('li', { textContent: `The Client did not send ${w}.${limited ? ' Without a supported manifest, the Client sends only a generic stop.' : ''}` })),
        ...requests.map(([id, r]) => el('li', {},
          // A cancel the operator asked for that ended the request reads as that, once.
          r.cancel && r.stage === 'CANCELLED'
            ? `Request ${id}: ${r.operation}: cancelled at the request of ${clientName}`
            : `Request ${id}: ${r.operation}: ${r.stage}${r.result === 'UNKNOWN' || r.result === r.stage ? '' : `, ${r.result}`}${r.preempting ? ` (preempted by ${r.preempting})` : ''}`,
          ...(r.output ? [': ', el('code', { textContent: r.output })] : []),
          ...(r.cancel && r.stage !== 'CANCELLED' ? [`; cancel: ${r.cancel}`] : []),
          ...(outstanding(r.stage) ? [' ', el('button', { type: 'button', textContent: `Cancel request ${id}`, onclick: () => operate({ client: clientId, cancel: Number(id) }) })] : []))))] : []),
    ];
  }

  /** Forms for the profile actions and properties of a Function, from the profiles this Client has verified: one typed field per input. */
  function profileForms(clientId: string, m: ManagerBelief, key: string, payloadId: number, functionId: number): Node[] {
    const decl = managerOf(key)?.payloads.find((p) => p.payloadId === payloadId)?.functions.find((f) => f.functionId === functionId);
    const docs = (decl?.profiles ?? []).filter((d) => m.profiles?.[profileKey(d as any)] === 'verified');
    const send = (profile: Record<string, unknown>) => operate({ client: clientId, payloadId, functionId, profile } as Operation);
    /** The typed fields of an input beside the button that sends it; nothing is sent while a field is not valid. */
    const withInput = (label: string, verb: string, schema: Record<string, any>, go: (input: unknown) => void) => {
      const input = schemaInput(label, schema);
      const form = el('form', { className: 'actions input-form' }, ...input.nodes, el('button', { type: 'submit', textContent: verb }));
      form.onsubmit = (e) => {
        e.preventDefault();
        try { go(input.read()); } catch { form.querySelector('input')?.setCustomValidity('Not valid JSON'); form.reportValidity(); }
      };
      return form;
    };
    const forms = docs.flatMap((d: any) => [
      ...(d.actions ?? []).map((a: any) => a.inputSchema
        ? withInput(a.name, a.name, a.inputSchema, (input) => send({ action: a.actionId, input }))
        : el('div', { className: 'actions' }, el('button', { type: 'button', textContent: a.name, onclick: () => send({ action: a.actionId }) }))),
      ...(d.properties ?? []).flatMap((p: any) => [
        ...(p.readable ? [el('div', { className: 'actions' }, el('button', { type: 'button', textContent: `Read ${p.name}`, onclick: () => send({ read: p.propertyId }) }))] : []),
        ...(p.writable ? [withInput(p.name, `Write ${p.name}`, p, (input) => send({ write: p.propertyId, input }))] : []),
      ]),
    ]);
    return forms.length ? [el('h4', { textContent: 'Profile actions and properties' }), ...forms] : [];
  }

  return { render, functionDetail };
}
