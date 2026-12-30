/**
 * Makes this OS's installer with electron-builder (electron-builder.yml), from
 * what `pnpm desktop:build` and `pnpm desktop:engine` made. Run by
 * `pnpm desktop:dist`, and by GitHub for releases (.github/workflows/desktop.yml).
 *
 * From the environment, all optional:
 *
 * - CHATTER_VERSION: the app's version, instead of the one in package.json.
 * - What it's signed with (signing.mjs). Without it the app isn't signed.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'electron-builder'
import { signing } from './signing.mjs'

const { signed, config, env, files } = signing(process.platform, process.env)
console.log(signed ? '==> Signing the app' : '==> No signing keys: the app won’t be signed')

const temp = mkdtempSync(join(tmpdir(), 'chatter-signing-'))
try {
  for (const [name, content] of Object.entries(files)) {
    const file = join(temp, name)
    writeFileSync(file, content, { mode: 0o600 })
    env[name] = file
  }
  Object.assign(process.env, env)
  const version = process.env.CHATTER_VERSION
  await build({ config: { ...config, ...(version && { extraMetadata: { version } }) } })
} finally {
  rmSync(temp, { recursive: true, force: true })
}
