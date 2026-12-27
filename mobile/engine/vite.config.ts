import { defineConfig } from 'vite'

const root = import.meta.dirname

/**
 * The iPhone's mail engine (main.ts), as one plain script beside the bundled
 * page, where `cap sync` picks it up. After the page's own build, which
 * empties the folder.
 */
export default defineConfig({
  root,
  publicDir: false,
  // JavaScriptCore on its own: no modules, no `process`.
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: `${root}/../www`,
    emptyOutDir: false,
    lib: {
      entry: `${root}/main.ts`,
      formats: ['iife'],
      name: 'chatterMail',
      fileName: () => 'mail-engine.js',
    },
  },
})
