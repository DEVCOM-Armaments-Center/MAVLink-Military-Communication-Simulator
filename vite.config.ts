import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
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
