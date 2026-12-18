// One function's operations at the Payload Manager: step 13 of the processing order, stops
// (preemption, joining, completion), and the Device's answers and events moving the lifecycle.
// GP #operations, #stops, #lifecycle-preconditions.
import type { Fields } from './codec.ts';
import { type Command, DEFAULT, deviceFunction } from './device.ts';
import {
  type Operation, type State, type Stop, type Traits,
  canReportArmed, conflicts, initialState, outcome, precondition, protectionRemoved, protectiveOf, resting, stopReached, transitional, undoes, undone,
} from './lifecycle.ts';
import { type ProfileTarget, IO_BYTES, canonical, conforms, utf8, valueSchema } from './profiles.ts';
import { INHIBIT_RULES } from './inhibitions.ts';
import type { DeviceAnswer, DeviceBehaviour, DeviceOutcome } from './project.ts';
import type { RequestRecord } from './records.ts';
import { type Rule, RULES } from './rules.ts';

/** One accepted or answered request. */
export interface Op {
  request: Fields;
  operation: Operation;
  source: { system: number; component: number };
  record?: RequestRecord;
  stop?: Stop;
  /** The stop this one joined, or the disarm that ran past it. */
  joined?: Op;
  /** For PROFILE: the action or property, and the input value. `operation` is then the action's lifecycle effect, or PROFILE. */
  profile?: ProfileTarget & { input?: unknown };
  /** Its latest stage, not counting answers to a cancel. */
  stage?: string;
  /** request_time_usec of the cancel answered CANCELLING: every later status carries it. */
  cancelTime?: bigint;
}

export interface Ending {
  stage: string;
  result: string;
  /** For PREEMPTED: the stop's requester (0/0 for another change) and the cause. */
  preempting?: { system: number; component: number; source: string };
  rule?: Rule;
  progressPct?: number;
  /** Canonical JSON of a PROFILE request's result or read value, with COMPLETED and SUCCESS. */
  output?: string;
  /** Set on an answer to a PAYLOAD_OPERATION_CANCEL: the cancel's request_time_usec. Such an answer is not recorded. */
  cancelTime?: bigint;
}

export interface Outputs {
  status(op: Op, ending: Ending): void;
  /** The function's lifecycle changed; report it. */
  changed(): void;
  /** A command passed to the Device, or the Device's answer to it. */
  device?(name: string, operation: string, fromDevice: boolean): void;
  /** The function's units changed; report them. */
  unitsChanged(): void;
  /** Whether a declared constraint excludes the operation, given what every function is running. */
  excluded?(op: Op): boolean;
  /** Whether a listed inhibition prevents the operation: one ACTIVE, or with `activeOnly` false also UNKNOWN or FAULT. */
  inhibited?(operation: Operation, activeOnly: boolean): boolean;
}

/** COMPLETED with a result: SUCCESS with its canonical JSON, FAILED when it does not validate, OUTPUT_TOO_LARGE when it does not fit. */
function completed(schema: object | undefined, value: unknown): Ending {
  if (!schema || value === undefined) return { stage: 'COMPLETED', result: 'SUCCESS' }; // no declared result: no output
  // shortcut: a value whose canonical form denotes a different number (an integer above 2^53) is not detected.
  if (!conforms(schema, value)) return { stage: 'COMPLETED', result: 'FAILED' };
  const output = canonical(value);
  return utf8(output).length > IO_BYTES ? { stage: 'COMPLETED', result: 'OUTPUT_TOO_LARGE' } : { stage: 'COMPLETED', result: 'SUCCESS', output };
}

const requesterOf = (op: Op) => ({ system: op.request.requester_system_id as number, component: op.request.requester_component_id as number });

export function functionOperations(traits: Traits, behaviour: DeviceBehaviour | undefined, after: (ms: number, action: () => void) => void, out: Outputs, state = initialState(traits)) {
  const fn = {
    state: state as State,
    availability: 'AVAILABLE',
    health: 'NOMINAL',
    changeSource: 'UNKNOWN',
    changeRequester: { system: 0, component: 0 },
  };
  // One unit is one future activation of a SINGLE or MULTIPLE function; a SINGLE function has a capacity of one.
  const capacity = traits.pattern === 'MULTIPLE' ? behaviour?.resource?.capacity ?? 1 : 1;
  const units = ['SINGLE', 'MULTIPLE'].includes(traits.pattern) ? { remaining: capacity, capacity, known: true, epoch: 1 } : undefined;
  const spent = () => !!units?.known && units.remaining === 0;
  /** The Device's profile property values, as reads return them until a write changes them. */
  const values = new Map((behaviour?.properties ?? []).map((p) => [p.propertyId, p.value]));
  /** How the Device carries out a request: its Behaviour for the action, property or generic operation. */
  const answerOf = (op: Op): DeviceAnswer => {
    const t = op.profile;
    if (t?.action) return behaviour?.actions?.find((a) => a.actionId === t.action.actionId) ?? DEFAULT;
    if (t?.property) return { durationMs: behaviour?.properties?.find((p) => p.propertyId === t.property.propertyId)?.durationMs ?? 100, outcome: 'succeeds' };
    return behaviour?.operations?.[`PAYLOAD_OPERATION_${op.operation}`] ?? DEFAULT;
  };
  const what = (op: Op) => (op.profile?.action ? op.profile.action.name : op.profile ? `${op.profile.read ? 'read' : 'write'} ${op.profile.property.name}` : op.operation.toLowerCase());
  /** How many cancels each operation has had: the n-th takes the Device's n-th cancel answer. */
  const cancels = new WeakMap<Op, number>();
  /** Operations not yet at a final stage, in order of acceptance. */
  const outstanding: Op[] = [];

  const setState = (state: State, source: string, requester = { system: 0, component: 0 }) => {
    if (state === fn.state && source === fn.changeSource && requester.system === fn.changeRequester.system) return;
    Object.assign(fn, { state, changeSource: source, changeRequester: requester });
    out.changed();
  };
  const end = (op: Op, ending: Ending) => {
    outstanding.splice(outstanding.indexOf(op), 1);
    out.status(op, ending);
    // Stops that joined this one end with it, unless they already have what they asked for.
    for (const j of outstanding.filter((o) => o.joined === op)) end(j, stopReached(j.stop!, fn.state) ? SUCCESS : ending);
  };
  const SUCCESS = { stage: 'COMPLETED', result: 'SUCCESS' };

  /** The state each Device command started from, restored when it fails. */
  const before = new WeakMap<Command<Op>, State>();
  const device = deviceFunction<Op>(behaviour, after, {
    start(c) {
      out.device?.(`Device interface: ${what(c.owner)}${c.owner.profile?.input === undefined ? '' : ` ${canonical(c.owner.profile.input)}`}`, c.operation, false);
      if (outstanding.includes(c.owner)) out.status(c.owner, { stage: 'EXECUTING', result: 'UNKNOWN', progressPct: c.answer.progressPct });
      before.set(c, fn.state);
      const moving = transitional(c.operation as Operation);
      // A deactivate of a function that is not active moves nothing.
      if (moving && !(c.operation === 'DEACTIVATE' && stopReached('DEACTIVATE', fn.state))) setState(moving, 'REQUEST', requesterOf(c.owner));
    },
    done(c, result) {
      out.device?.(`Device interface: ${what(c.owner)} ${result}`, c.operation, true);
      const op = c.owner;
      // The unit a discrete activation needed leaves the count once it cannot be used again, however the activation ended.
      const unit = !units || op.operation !== 'ACTIVATE' ? undefined
        : result === 'succeeds' ? 'spent' : behaviour?.operations?.PAYLOAD_OPERATION_ACTIVATE?.unit ?? 'reusable';
      if (unit === 'spent') units!.remaining = Math.max(0, units!.remaining - 1);
      if (unit === 'unknown') units!.known = false;
      if (result === 'succeeds') {
        // A write, or an action whose lifecycleEffect is none, moves no lifecycle state.
        if (op.operation !== 'PROFILE') setState(outcome(op.operation, traits, fn.state, spent()), 'REQUEST', requesterOf(op));
        const t = op.profile;
        if (t?.property) values.set(t.property.propertyId, t.input); // a write
        const result = t?.action && behaviour?.actions?.find((a) => a.actionId === t.action.actionId)?.result;
        if (outstanding.includes(op) && !op.stop) end(op, t?.action ? completed(t.action.resultSchema, result) : SUCCESS);
      } else {
        // After a failure the function reports the state actually observed: where it was before, where
        // its spent unit leaves it, or UNKNOWN while it is not known whether the unit is still there.
        if (result === 'faults') fn.health = 'FAULT';
        const observed = unit === 'unknown' ? 'UNKNOWN' : unit === 'spent' ? outcome('ACTIVATE', traits, fn.state, spent()) : before.get(c)!;
        setState(observed, 'REQUEST', requesterOf(op));
        if (outstanding.includes(op)) end(op, { stage: 'FAILED', result: failure(result, !!(op.stop ?? protectiveOf(op.operation, traits))) });
      }
      if (unit === 'spent' || unit === 'unknown') out.unitsChanged();
      settleStops();
    },
  });

  /** An outstanding stop completes once the function is in the state it asks for, unless something on the device could still undo it. */
  function settleStops() {
    const running = device.running();
    for (const s of outstanding.filter((o) => o.stop && !o.joined)) {
      const undoable = running && running.owner !== s && undoes(s.stop!, running.operation as Operation);
      if (stopReached(s.stop!, fn.state) && !undoable) end(s, SUCCESS);
    }
  }

  return {
    fn,
    /** The function's units, when its activations are finite. `known` is false while a unit's fate is unknown. */
    units,
    /** Its outstanding operations, stops included. */
    outstanding: () => outstanding,
    /** Step 13 and what follows, for a request that passed steps 1 to 12. */
    request(op: Op) {
      return op.stop ? stop(op) : op.profile?.read ? read(op) : operate(op);
    },
    /**
     * Step 7 of the cancellation order and what follows, for an outstanding operation declared cancellable:
     * the Device decides, and a decision it has not made by `boundMs` is answered CANCEL_REFUSED at the bound.
     */
    cancel(op: Op, timeUsec: bigint, boundMs: number) {
      const n = cancels.get(op) ?? 0;
      cancels.set(op, n + 1);
      const running = device.running();
      const stopped = () => {
        op.cancelTime = timeUsec;
        end(op, { stage: 'CANCELLED', result: 'CANCELLED' });
        settleStops();
      };
      if (running?.owner !== op) { // not on the Device yet: nothing to stop
        device.withdraw(op);
        op.cancelTime = timeUsec;
        out.status(op, { stage: 'CANCELLING', result: 'UNKNOWN' });
        return stopped();
      }
      const answers = answerOf(op).cancel ?? [{ decision: 'stops' as const, decideMs: 0 }];
      const d = answers[Math.min(n, answers.length - 1)];
      let answered = false;
      const refuse = () => {
        if (answered || !outstanding.includes(op)) return;
        answered = true;
        out.status(op, { stage: op.stage!, result: 'CANCEL_REFUSED', cancelTime: timeUsec });
      };
      out.device?.('Device interface: stop', op.operation, false);
      after(boundMs, refuse);
      after(d.decideMs, () => {
        if (device.running() !== running) return; // it ended meanwhile
        if (d.decision === 'refuses') {
          out.device?.('Device interface: cannot stop', op.operation, true);
          return refuse();
        }
        answered = true; // a decision after a refusal at the bound still takes effect
        out.device?.('Device interface: starts to stop', op.operation, true);
        op.cancelTime = timeUsec;
        out.status(op, { stage: 'CANCELLING', result: 'UNKNOWN' });
        after(d.stopMs ?? 0, () => {
          if (device.running() !== running) return;
          out.device?.('Device interface: stopped', op.operation, true);
          device.stop(op);
          setState(before.get(running)!, 'REQUEST', requesterOf(op));
          stopped();
        });
      });
    },
    /** A Device event: the function changes by itself, by an outside input, or by policy. */
    event(state: State, source: string) {
      if (state === fn.state) return;
      // COMPLETED says the last unit is spent, however the function got there.
      if (state === 'COMPLETED' && units && !spent()) {
        Object.assign(units, { remaining: 0, known: true });
        out.unitsChanged();
      }
      setState(state, source);
      const cause = { stage: 'CANCELLED', result: 'PREEMPTED', preempting: { system: 0, component: 0, source } };
      for (const o of [...outstanding]) {
        if (!outstanding.includes(o)) continue;
        const removes = protectiveOf(o.operation, traits);
        if (removes) {
          // Completes as a stop does when the change leaves the function where it asks; otherwise the device answers it.
          if (protectionRemoved(removes, state)) end(o, SUCCESS);
        } else if (!o.stop) {
          device.withdraw(o);
          end(o, cause); // ended by a change it did not make
        } else if (!o.joined && undone(o.stop, state)) {
          device.withdraw(o);
          end(o, cause); // the Payload Manager cannot override a change that undoes the stop
        }
      }
      settleStops();
    },
    /** The payload was replaced: every outstanding operation ends, and none is carried out on the replacement. */
    retire(ending: Ending) {
      for (const o of [...outstanding]) {
        if (!outstanding.includes(o)) continue;
        device.withdraw(o);
        end(o, ending);
      }
    },
    /** The state the function rests in: where a command still on the Device started from. */
    resting(): State {
      const running = device.running();
      return running && transitional(running.operation as Operation) === fn.state ? before.get(running)! : fn.state;
    },
    /** A Device event on the units: one is spent, or the resource is replenished, without a request. */
    unitsEvent(change: 'unit-spent' | 'replenished', source: string) {
      if (!units) return;
      const reconciled = !units.known && fn.state === 'UNKNOWN';
      if (change === 'unit-spent') units.remaining = Math.max(0, units.remaining - 1);
      else Object.assign(units, { remaining: units.capacity, epoch: (units.epoch % 0xffffffff) + 1 }); // wraps to 1, never to 0
      units.known = true;
      // shortcut: a replenishment also clears the Device's fault, as GP's Single-Use Activation Interrupted draws it; split them when a Device event can clear a fault.
      const healed = change === 'replenished' && fn.health === 'FAULT';
      if (healed) fn.health = 'NOMINAL';
      out.unitsChanged();
      // A function at rest goes where its units leave it: COMPLETED without one, and out of COMPLETED once replenished.
      // COMPLETED of a protective function that can report ARMED means it may still hold its arming.
      const held = fn.state === 'COMPLETED' && traits.flags.has('PROTECTIVE');
      const armed = canReportArmed(traits) && (fn.state === 'ARMED' || reconciled || held);
      const next = reconciled || ['ARMED', 'DISARMED', 'INACTIVE', 'COMPLETED'].includes(fn.state) ? resting(traits, armed, spent()) : fn.state;
      if (next !== fn.state) this.event(next, source);
      else if (healed) out.changed();
    },
  };

  function counted(): State {
    // An operation counts from its acceptance, whatever the last report shows.
    for (const o of outstanding) {
      const t = transitional(o.operation);
      if (t) return t;
    }
    return fn.state;
  }

  function operate(op: Op) {
    const removes = protectiveOf(op.operation, traits);
    if (removes) {
      if (protectionRemoved(removes, counted())) return out.status(op, { ...SUCCESS, rule: RULES.protective });
      // Refused only when busy or by a currently ACTIVE inhibition; availability and health never refuse it.
      if (outstanding.length || out.excluded?.(op)) return out.status(op, { stage: 'REJECTED', result: 'UNAVAILABLE', rule: RULES.protective });
      if (out.inhibited?.(op.operation, true)) return out.status(op, { stage: 'REJECTED', result: 'INHIBITED', rule: RULES.protective });
      accept(op);
      return device.send(op.operation, op, answerOf(op));
    }
    const pre = precondition(op.operation, counted(), traits, outstanding.length > 0);
    // Already in that state: nothing changes. An action's input would not be applied, so it gets WRONG_STATE.
    if (pre === 'already') return out.status(op, op.profile ? { stage: 'REJECTED', result: 'WRONG_STATE' } : { ...SUCCESS, rule: RULES.lifecycle });
    if (pre === 'wrong-state') return out.status(op, { stage: 'REJECTED', result: 'WRONG_STATE' });
    if (fn.availability === 'NOT_PRESENT' || fn.availability === 'UNAVAILABLE') return out.status(op, { stage: 'REJECTED', result: 'UNAVAILABLE' });
    if (outstanding.length || out.excluded?.(op)) return out.status(op, { stage: 'REJECTED', result: 'UNAVAILABLE' }); // busy, or a declared constraint excludes it
    // The resource policy: an activation needs a unit that is known to be there.
    if (op.operation === 'ACTIVATE' && units && !(units.known && units.remaining > 0)) return out.status(op, { stage: 'REJECTED', result: 'UNAVAILABLE' });
    // shortcut: no health policy refuses an operation.
    if (out.inhibited?.(op.operation, false)) return out.status(op, { stage: 'REJECTED', result: 'INHIBITED', rule: INHIBIT_RULES.inhibited });
    accept(op);
    device.send(op.operation, op, answerOf(op));
  }

  /** A property read changes nothing, so it never makes the function busy, and is not queued behind its operations. */
  function read(op: Op) {
    if (fn.availability === 'NOT_PRESENT' || fn.availability === 'UNAVAILABLE') return out.status(op, { stage: 'REJECTED', result: 'UNAVAILABLE' });
    const p = op.profile!.property;
    out.device?.(`Device interface: read ${p.name}`, 'PROFILE', false);
    after(answerOf(op).durationMs, () => {
      const value = values.get(p.propertyId);
      out.device?.(`Device interface: ${p.name} ${value === undefined ? 'unknown' : canonical(value)}`, 'PROFILE', true);
      out.status(op, value === undefined ? { stage: 'FAILED', result: 'FAILED' } : completed(valueSchema(p), value));
    });
  }

  function accept(op: Op) {
    outstanding.push(op);
    out.status(op, { stage: 'ACCEPTED', result: 'UNKNOWN' });
  }

  function stop(op: Op) {
    const kind = op.stop!;
    const running = device.running();
    const undoable = !!running && undoes(kind, running.operation as Operation);
    // Already in the state it asks for: SUCCESS on arrival.
    if (stopReached(kind, counted()) && !undoable) return out.status(op, { ...SUCCESS, rule: RULES.lifecycle });

    // A stop joins an outstanding stop with the same or a stronger effect.
    const stronger = outstanding.find((o) => o.stop && !o.joined && (o.stop === kind || o.stop === 'DISARM'));
    if (stronger) {
      op.joined = stronger;
      return accept(op);
    }

    // It ends every outstanding operation it conflicts with, whoever sent it.
    const by = { ...requesterOf(op), source: 'REQUEST' };
    const others = [...outstanding];
    accept(op);
    for (const o of others) {
      if (o.stop) {
        // A disarm runs past an outstanding deactivate, which then ends with it.
        if (kind === 'DISARM') device.withdraw(o);
        o.joined = op;
        continue;
      }
      if (!conflicts(kind, o.operation)) continue;
      // A discrete activation already on the device cannot be stopped (a Runtime-only manager declares nothing cancellable).
      const discreteOnDevice = o.operation === 'ACTIVATE' && traits.pattern !== 'CONTINUOUS' && running?.owner === o;
      if (discreteOnDevice) continue;
      device.withdraw(o);
      end(o, { stage: 'CANCELLED', result: 'PREEMPTED', preempting: by });
    }
    device.send(kind, op, answerOf(op)); // an accepted stop is always attempted on the device
  }
}

const failure = (o: DeviceOutcome, stop: boolean) => (o === 'faults' ? 'FAULT' : stop ? 'UNAVAILABLE' : 'FAILED');
