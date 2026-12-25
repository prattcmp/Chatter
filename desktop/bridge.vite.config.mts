/**
 * Bundles the Proton bridge (proton/) for the desktop app's main process:
 * one CommonJS file with every dependency inlined, next to main.js. Run by
 * `pnpm desktop:build` (`vite build --config desktop/bridge.vite.config.mts`).
 */
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))

export default defineConfig({
  root,
  configFile: false,
  publicDir: false,
  logLevel: 'warn',
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: fileURLToPath(new URL('../proton/desktop_entry.ts', import.meta.url)),
    outDir: fileURLToPath(new URL('./dist', import.meta.url)),
    emptyOutDir: false,
    target: 'node22',
    minify: false,
    sourcemap: false,
    rollupOptions: {
      output: { format: 'cjs', entryFileNames: 'proton_bridge.cjs', codeSplitting: false },
    },
  },
})
