// The Device behind a Payload Manager, scripted by Device Behaviours (Project data; ticket 18
// builds them from blocks). The device interface is not defined by the protocol (GP:71), so
// the Device here only takes one command at a time per function and answers after a duration.
import type { DeviceBehaviour, DeviceOutcome } from './project.ts';

const DEFAULT = { durationMs: 500, outcome: 'succeeds' as DeviceOutcome };

export interface Command<T> {
  /** Short PAYLOAD_OPERATION name. */
  operation: string;
  owner: T;
  started: boolean;
}

/** One function's Device: a queue of commands it carries out one at a time, none abandoned once started. */
export function deviceFunction<T>(
  behaviour: DeviceBehaviour | undefined,
  after: (ms: number, action: () => void) => void,
  on: { start(c: Command<T>): void; done(c: Command<T>, outcome: DeviceOutcome): void },
) {
  const queue: Command<T>[] = [];
  const next = () => {
    const c = queue[0];
    if (!c || c.started) return;
    c.started = true;
    on.start(c);
    const { durationMs, outcome } = behaviour?.operations?.[`PAYLOAD_OPERATION_${c.operation}`] ?? DEFAULT;
    after(durationMs, () => {
      queue.shift();
      on.done(c, outcome);
      next();
    });
  };
  return {
    send(operation: string, owner: T) {
      queue.push({ operation, owner, started: false });
      next();
    },
    /** Withdraws a command the Device has not started; one it has started runs to its end. */
    withdraw(owner: T) {
      const i = queue.findIndex((c) => c.owner === owner && !c.started);
      if (i >= 0) queue.splice(i, 1);
    },
    /** The command the Device is carrying out, if any. */
    running: () => (queue[0]?.started ? queue[0] : undefined),
  };
}
