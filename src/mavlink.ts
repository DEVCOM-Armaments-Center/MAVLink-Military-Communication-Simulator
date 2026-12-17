// The generated MAVLink-M library (mavlink/v2.0.js), loaded for the browser.
import './mavlink-globals.ts';
import '../mavlink/v2.0.js';

// The library is untyped generated code.
export const { mavlink20, MAVLink20Processor } = globalThis as any;

// v2.0.js loads jspack with a dynamic import and swallows a failure, so nothing
// can pack or parse until that settles. Resolve once a HEARTBEAT packs.
export async function mavlinkReady(tries = 200): Promise<void> {
  for (let i = 0; i < tries; i++) {
    try {
      new mavlink20.messages.heartbeat(0, 0, 0, 0, 0).pack(new MAVLink20Processor());
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  throw new Error('jspack did not load: check mavlink/local_modules/jspack/jspack.js');
}
