import { defineConfig } from 'vite'

const root = import.meta.dirname

/** The desktop app's mail process (main.ts) as one file, beside the app's own code in dist/. */
export default defineConfig({
  root,
  publicDir: false,
  build: {
    ssr: `${root}/main.ts`,
    target: 'node24',
    outDir: `${root}/../dist`,
    emptyOutDir: false,
    rolldownOptions: { output: { format: 'cjs', entryFileNames: 'mail_worker.js' } },
  },
  // Everything's in it: the app ships no node_modules (scripts/no_dependencies.cjs).
  ssr: { noExternal: true },
})
