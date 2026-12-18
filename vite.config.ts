import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The simulator's own commit, for the footer: a TDP can cite the exact build. A copy with no .git (a ZIP) builds as 'unknown'.
let commit = 'unknown';
try {
  commit = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
} catch {}

export default defineConfig({
  define: { __COMMIT__: JSON.stringify(commit) },
  base: './', // GitHub Pages serves the site under /<repository>/
  build: { rollupOptions: { input: ['index.html', 'about.html', 'docs/notes/runtime-only-payload-manager.html'] } },
  resolve: {
    alias: {
      // v2.0.js has require("jspack") in its Node-only branch. It never runs in a
      // browser, but the bundler still has to resolve it.
      jspack: fileURLToPath(new URL('./mavlink/local_modules/jspack/jspack.js', import.meta.url)),
    },
  },
});
