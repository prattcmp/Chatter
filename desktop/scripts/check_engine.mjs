/**
 * Boots a mail engine (build_engine.mjs) as the app does: with Electron's own
 * Node, in local mail mode, on a fresh database. Asks it for the Email tab's
 * state with its token, and stops it.
 *
 * build_engine.mjs checks each engine it makes. An installed app's can be
 * checked too:
 *
 *   node desktop/scripts/check_engine.mjs <the app's program> <its resources/engine>
 */
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/** A free port on loopback. */
const freePort = () =>
  new Promise((done, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => done(port))
    })
  })

export async function checkEngine(electron, engine) {
  const data = mkdtempSync(join(tmpdir(), 'chatter-engine-'))
  const port = await freePort()
  const token = randomBytes(32).toString('base64url')
  const options = {
    cwd: engine,
    stdio: 'inherit',
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      APP_URL: `http://127.0.0.1:${port}`,
      APP_KEY: randomBytes(32).toString('base64url'),
      LOG_LEVEL: 'warn',
      SESSION_DRIVER: 'memory',
      DB_CONNECTION: 'sqlite',
      DB_DATABASE: join(data, 'mail.sqlite3'),
      CHATTER_LOCAL_MAIL: 'true',
      LOCAL_MAIL_TOKEN: token,
      LOCAL_AI_ENABLED: 'true',
      LOCAL_AI_DOWNLOADS: 'true',
      LOCAL_AI_MODELS_PATH: join(data, 'models'),
      PROTON_BRIDGE_IMAP_PORT: String(await freePort()),
      PROTON_BRIDGE_SMTP_PORT: String(await freePort()),
    },
  }
  try {
    execFileSync(electron, ['ace.js', 'migration:run', '--force'], options)
    const server = spawn(electron, ['bin/server.js'], options)
    try {
      const base = `http://127.0.0.1:${port}`
      let healthy = false
      for (let i = 0; i < 100 && !healthy; i++) {
        await new Promise((done) => setTimeout(done, 200))
        healthy = await fetch(`${base}/health`).then(
          (r) => r.ok,
          () => false
        )
      }
      if (!healthy) throw new Error('The engine never answered /health')
      const headers = { authorization: `Bearer ${token}`, accept: 'application/json' }
      const state = await fetch(`${base}/api/mail/state`, { headers })
      if (!state.ok) throw new Error(`/api/mail/state answered ${state.status}`)
      const ai = await fetch(`${base}/api/mail/ai/models`, { headers }).then((r) => r.json())
      if (!ai.runtime || !ai.downloadsAllowed) throw new Error('Local AI does not run in it')
      const refused = await fetch(`${base}/api/mail/state`, {
        headers: { accept: 'application/json' },
      })
      if (refused.status !== 401) throw new Error(`Without the token: ${refused.status}`)
    } finally {
      // Asked to stop, then made to (as the app does on quit).
      const exited = new Promise((done) => server.once('exit', done))
      server.kill('SIGTERM')
      const timer = setTimeout(() => server.kill('SIGKILL'), 5000)
      await exited
      clearTimeout(timer)
    }
  } finally {
    // Windows lets go of a stopped program's files a moment later.
    rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}

if (import.meta.main) {
  const [electron, engine] = process.argv.slice(2)
  if (!electron || !engine) {
    console.error('Usage: node check_engine.mjs <the app’s program> <its engine folder>')
    process.exit(2)
  }
  await checkEngine(resolve(electron), resolve(engine))
  console.log(`The engine in ${engine} works`)
}
