// Lets Node load src/mavlink.ts: v2.0.js takes its Node branch there, which wants
// require() and a global jspack. Import this before anything under src/.
import { createRequire } from 'node:module';
import JSPack from '../mavlink/local_modules/jspack/jspack.js';

globalThis.jspack = new JSPack();
globalThis.require = createRequire(new URL('../mavlink/v2.0.js', import.meta.url));
