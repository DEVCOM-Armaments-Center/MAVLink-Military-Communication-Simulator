// The Payload Manager's processing order for PAYLOAD_OPERATION_REQUEST, steps 1 to 12.
// Step 13, the function's condition, belongs to the operations it checks (operations.ts).
// GP #processing-order, with the stop exceptions of GP #stops.
import { type ManagerClock, TOLERANCE_MS } from './clock.ts';
import type { Control } from './control.ts';
import type { Fields } from './codec.ts';
import { type Operation, type Stop, type Traits, stopOf } from './lifecycle.ts';
import { type ProfileTarget, IO_BYTES, binding, conforms, decodeCanonical, declaring, roleOf, valueSchema } from './profiles.ts';
import type { RequestRecord } from './records.ts';

/** What the processing order needs to know about the manager and its functions. */
export interface Context {
  systemId: number;
  componentId: number;
  nowMs: number;
  clock: ManagerClock;
  /** Its local authorisation policy: the other systems it accepts requests from; undefined, every requester is authorised. */
  authorised?: number[];
  /** The operator control it applies (GP #operator-control); undefined while it applies none. */
  control?: Control;
  /** The function's current description and instance, or undefined when it does not exist. */
  lookup(payloadId: number, functionId: number): {
    traits: Traits; instanceEpoch: bigint; descriptorRevision: number;
    /** Capability profile documents bound to the function; none for a Runtime-only Payload Manager. */
    profiles: any[];
    /** Whether the Payload Manager knows the payload was replaced since `epoch`. */
    replacedSince?(epoch: bigint): boolean;
  } | undefined;
  records: {
    find(request: Fields, nowMs: number): RequestRecord | undefined;
    add(request: Fields, stop: boolean, nowMs: number): RequestRecord | undefined;
  };
}

export type Verdict =
  | { answer: 'ignore' } // steps 1 to 3: no status at all
  | { answer: 'repeat'; record: RequestRecord } // step 4: answered from the record
  | { answer: 'reject'; result: string; record?: RequestRecord } // steps 4 to 12: REJECTED
  | { answer: 'check-condition'; stop?: Stop; record?: RequestRecord; operation: Operation; profile?: ProfileTarget & { input?: unknown } }; // passed 1 to 12; a stop without room has no record

const GENERIC: Record<string, string> = { ARM: 'ARM', DISARM: 'DISARM', ACTIVATE: 'ACTIVATE', DEACTIVATE: 'DEACTIVATE', RESET: 'RESET', RUN_SELF_TEST: 'SELF_TEST' };
/** An action's lifecycleEffect moves the lifecycle as the generic operation would; PROFILE when it moves nothing. */
const EFFECT: Record<string, Operation> = { arm: 'ARM', disarm: 'DISARM', activate: 'ACTIVATE', deactivate: 'DEACTIVATE' };

/**
 * `r` holds the request's raw values with `operation` and `time_basis` as short enum names;
 * `source` is its packet source.
 */
export function processRequest(r: Fields & { operation: Operation; time_basis: string }, source: { system: number; component: number }, ctx: Context): Verdict {
  // 1. Addressed to another Payload Manager.
  if (r.target_system !== ctx.systemId || r.target_component !== ctx.componentId) return { answer: 'ignore' };
  // 2. Requester IDs differ from the packet source. shortcut: no trusted Gateways and no signing (out of scope).
  if (r.requester_system_id !== source.system || r.requester_component_id !== source.component) return { answer: 'ignore' };
  // 3. Nothing a status could be matched to.
  if (!r.requester_system_id || !r.requester_component_id || !r.session_id) return { answer: 'ignore' };

  // Classified against the current description before step 4.
  const fn = ctx.lookup(r.payload_id as number, r.function_id as number);
  const profile = r.operation === 'PROFILE' && fn ? declaring(fn.profiles, r) : undefined;
  // A profile action is a stop only when it resolves, under the current descriptor, to one that disarms or deactivates.
  const operation = !profile ? r.operation : profile.action && r.descriptor_revision === fn!.descriptorRevision ? EFFECT[profile.action.lifecycleEffect] ?? 'PROFILE' : 'PROFILE';
  const stop = stopOf(operation, fn?.traits);
  const generic = r.operation !== 'PROFILE';

  // 4. A repeat is answered from its record; a request with no room is not recorded.
  const recorded = ctx.records.find(r, ctx.nowMs);
  if (recorded) return { answer: 'repeat', record: recorded };
  const record = ctx.records.add(r, !!stop, ctx.nowMs);
  if (!record && !stop) return { answer: 'reject', result: 'TEMPORARILY_REJECTED' };
  const reject = (result: string): Verdict => ({ answer: 'reject', result, record });

  // 5. Authorisation, which applies to a stop too (GP #stops lists no exception), and operator control.
  if (ctx.authorised && r.requester_system_id !== ctx.systemId && !ctx.authorised.includes(r.requester_system_id as number)) return reject('DENIED');
  // Never refused for control: its own system's components, stops, and property reads (cancels are another message).
  const read = r.operation === 'PROFILE' && !!r.property_id && !r.input_len;
  if (ctx.control && r.requester_system_id !== ctx.systemId && !stop && !read) {
    // Special controlled operations: an arm or activate, generic or by an action, and a protective disarm or deactivate (not a stop, so here).
    const special = ['ARM', 'ACTIVATE', 'DISARM', 'DEACTIVATE'].includes(operation);
    const { main, secondary } = ctx.control;
    const inControl = main !== 0 && (r.requester_system_id === main || (!special && secondary.includes(r.requester_system_id as number)));
    if (!inControl) return reject('NOT_IN_CONTROL');
  }

  // 6. Structurally invalid.
  if (r.operation === 'NONE' || !(r.operation in GENERIC || r.operation === 'PROFILE')) return reject('UNSUPPORTED');
  if (!r.payload_id || !r.function_id) return reject('INVALID_TARGET');
  if (r.operation === 'PROFILE') {
    if (!r.action_id === !r.property_id || !r.binding_id) return reject('UNKNOWN_ACTION');
    if ((r.input_len as number) > 64) return reject('INVALID_INPUT');
  } else {
    if (r.profile_version || r.action_id || r.property_id || r.binding_id) return reject('UNKNOWN_ACTION');
    if (r.input_len) return reject('INVALID_INPUT');
  }

  // 7. No such payload or function.
  if (!fn) return reject('INVALID_TARGET');

  // 8. A generic stop acts on the current instance whatever epoch it names, unless the payload is known replaced since.
  if (stop && generic ? fn.replacedSince?.(r.instance_epoch as bigint) : r.instance_epoch === 0n || r.instance_epoch !== fn.instanceEpoch) return reject('STALE_INSTANCE');

  // 9. Freshness. A stop is rejected only when its lifetime has demonstrably ended.
  const valid = r.valid_for_msec as number;
  const lifetime = Math.min(valid, 60000);
  // A time estimated for another instance's clock cannot be placed on this one; only a stop gets this far with one.
  const otherInstance = r.time_basis === 'INSTANCE_MONOTONIC' && r.instance_epoch !== fn.instanceEpoch;
  const stampedMs = otherInstance ? undefined : ctx.clock.stampedMs(r);
  if (stop) {
    if (!valid || (stampedMs !== undefined && stampedMs <= ctx.nowMs + TOLERANCE_MS && ctx.nowMs > stampedMs + lifetime)) return reject('EXPIRED');
  } else if (stampedMs === undefined || !valid || valid > 60000 || stampedMs > ctx.nowMs + TOLERANCE_MS || ctx.nowMs > stampedMs + valid) {
    return reject('EXPIRED');
  }

  // 10. The description the requester read, not checked for a generic stop; for PROFILE, the declaring profile's version.
  if ((!stop || !generic) && r.descriptor_revision !== fn.descriptorRevision) return reject('PROFILE_MISMATCH');
  if (profile && profile.doc.profileVersion !== r.profile_version) return reject('PROFILE_MISMATCH');

  // 11. A generic operation the function does not advertise; for PROFILE, an action, property or binding that does not resolve.
  if (generic) {
    if (!fn.traits.flags.has(GENERIC[r.operation])) return reject('UNSUPPORTED');
    return { answer: 'check-condition', stop, record, operation };
  }
  const len = r.input_len as number;
  if (!profile || !binding(profile, roleOf(profile, len), r.binding_id)) return reject('UNKNOWN_ACTION');

  // 12. The input must be the canonical form of a value its schema accepts; a read and an action without inputSchema carry none.
  const schema = profile.action ? profile.action.inputSchema : len ? valueSchema(profile.property) : undefined;
  if (!schema) return len ? reject('INVALID_INPUT') : { answer: 'check-condition', stop, record, operation, profile: { ...profile, read: !profile.action } };
  const bytes = Array.from(String(r.input ?? ''), (c) => c.charCodeAt(0)).slice(0, Math.min(len, IO_BYTES));
  while (bytes.length < len) bytes.push(0); // the library drops trailing zeros
  const input = decodeCanonical(bytes);
  if (!input || !conforms(schema, input.value)) return reject('INVALID_INPUT');
  return { answer: 'check-condition', stop, record, operation, profile: { ...profile, input: input.value } };
}
