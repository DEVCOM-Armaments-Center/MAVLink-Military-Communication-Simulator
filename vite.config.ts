import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  // The simulator's own commit, for the footer: a TDP can cite the exact build.
  define: { __COMMIT__: JSON.stringify(execSync('git rev-parse --short HEAD').toString().trim()) },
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
