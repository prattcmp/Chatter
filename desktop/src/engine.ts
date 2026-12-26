/**
 * The mail engine: the Chatter server itself, run by this app in local mail
 * mode (config/local_mail.ts on the server) for mailboxes kept on this
 * computer. Their mail, passwords and Proton sessions live in its database
 * here, and the Chatter server never hears of them. It also runs the local
 * AI for rules on mail that only this person's devices can read.
 *
 * - Built into engine/ by scripts/build_engine.mjs; shipped as a resource.
 * - Run with this app's own Node (ELECTRON_RUN_AS_NODE) on 127.0.0.1, on a
 *   fresh port, with a fresh token each launch. Only the app's own pages
 *   get the token (engine:info, see fromApp in main.ts).
 * - Its APP_KEY, which encrypts the saved sign-ins, is kept encrypted with
 *   the system's keychain (safeStorage). Without one there's no local mail.
 * - Started at launch once it has been used, otherwise when the page first
 *   asks to add a mailbox or to use the AI. Restarted if it stops; stopped on quit.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createWriteStream, existsSync, type WriteStream } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { app, ipcMain, safeStorage, type IpcMainInvokeEvent } from 'electron'
import { ORIGIN } from './paths'

export type EngineInfo = { origin: string; token: string }

/** Proton's usual bridge ports first, so mail apps set up for them keep working. */
const PROTON_PORTS = [
  { imap: 1143, smtp: 1025 },
  { imap: 11143, smtp: 11025 },
]
const HEALTH_WAIT_MS = 30_000
const STOP_WAIT_MS = 5_000
/** Stopping this many times within a minute of starting means something's wrong: give up. */
const MAX_QUICK_CRASHES = 4

const engineDir = () =>
  app.isPackaged ? join(process.resourcesPath, 'engine') : join(__dirname, '..', 'engine')
const dataDir = () => join(app.getPath('userData'), 'mail-engine')
const databaseFile = () => join(dataDir(), 'mail.sqlite3')
const keyFile = () => join(dataDir(), 'key.bin')

/* --------------------------------- Helpers -------------------------------- */

function freePort(port = 0) {
  return new Promise<number | null>((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(null))
    server.listen(port, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolve(typeof address === 'object' && address ? address.port : null))
    })
  })
}

async function protonPorts() {
  for (const ports of PROTON_PORTS) {
    if ((await freePort(ports.imap)) && (await freePort(ports.smtp))) return ports
  }
  return { imap: (await freePort())!, smtp: (await freePort())! }
}

/** The engine's APP_KEY: made once, kept encrypted with the keychain. */
async function appKey() {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error(
      'This computer has no keychain for Chatter to keep mail sign-ins in, so mailboxes can’t stay on it.'
    )
  }
  const save = async (key: string) => {
    await writeFile(`${keyFile()}.tmp`, await safeStorage.encryptStringAsync(key), { mode: 0o600 })
    await rename(`${keyFile()}.tmp`, keyFile())
  }
  let stored: Buffer | null = null
  try {
    stored = await readFile(keyFile())
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (stored) {
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(stored)
    // The keychain's key was rotated or upgraded: kept again under the new one.
    if (shouldReEncrypt) await save(result)
    return result
  }
  const key = randomBytes(32).toString('base64url')
  await save(key)
  return key
}

function waitForExit(child: ChildProcess) {
  return new Promise<number | null>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve(child.exitCode)
    else child.once('exit', (code) => resolve(code))
  })
}

/* --------------------------------- Engine --------------------------------- */

let child: ChildProcess | null = null
let starting: Promise<EngineInfo> | null = null
let info: EngineInfo | null = null
let stopping = false
let quickCrashes = 0
let lastError: string | null = null
let log: WriteStream | null = null

function openLog() {
  log ??= createWriteStream(join(dataDir(), 'engine.log'), { flags: 'w' })
  return log
}

/** Runs the engine's own command line (ace) to the end. */
async function ace(args: string[], env: NodeJS.ProcessEnv) {
  const run = spawn(process.execPath, ['ace.js', ...args], {
    cwd: engineDir(),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  run.stdout?.pipe(openLog(), { end: false })
  run.stderr?.pipe(openLog(), { end: false })
  const code = await waitForExit(run)
  if (code !== 0) throw new Error(`The mail engine couldn’t set up its database (ace ${args[0]}).`)
}

async function waitForHealth(origin: string, process: ChildProcess) {
  const deadline = Date.now() + HEALTH_WAIT_MS
  while (Date.now() < deadline) {
    if (process.exitCode !== null) throw new Error('The mail engine stopped while starting.')
    const ok = await fetch(`${origin}/health`).then(
      (response) => response.ok,
      () => false
    )
    if (ok) return
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error('The mail engine didn’t start in time.')
}

async function start(): Promise<EngineInfo> {
  if (!existsSync(join(engineDir(), 'bin', 'server.js'))) {
    throw new Error(
      'This build of Chatter has no mail engine, so mailboxes can’t stay on this computer.'
    )
  }
  await mkdir(dataDir(), { recursive: true })
  const port = await freePort()
  if (!port) throw new Error('No port is free for the mail engine.')
  const proton = await protonPorts()
  const origin = `http://127.0.0.1:${port}`
  const token = randomBytes(32).toString('base64url')
  const env: NodeJS.ProcessEnv = {
    // Only what the engine needs: nothing from this app's own environment leaks in.
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    SYSTEMROOT: process.env.SYSTEMROOT,
    TMPDIR: process.env.TMPDIR,
    TEMP: process.env.TEMP,
    ELECTRON_RUN_AS_NODE: '1',
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    APP_URL: origin,
    APP_KEY: await appKey(),
    LOG_LEVEL: 'info',
    SESSION_DRIVER: 'memory',
    DB_CONNECTION: 'sqlite',
    DB_DATABASE: databaseFile(),
    CHATTER_LOCAL_MAIL: 'true',
    LOCAL_MAIL_TOKEN: token,
    LOCAL_MAIL_ORIGIN: ORIGIN,
    PROTON_BRIDGE_IMAP_PORT: String(proton.imap),
    PROTON_BRIDGE_SMTP_PORT: String(proton.smtp),
    // Rules' questions about mail that only this computer can read (or keeps).
    LOCAL_AI_ENABLED: 'true',
    LOCAL_AI_DOWNLOADS: 'true',
    LOCAL_AI_MODELS_PATH: join(dataDir(), 'models'),
  }

  await ace(['migration:run', '--force'], env)

  const server = spawn(process.execPath, ['bin/server.js'], {
    cwd: engineDir(),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stdout?.pipe(openLog(), { end: false })
  server.stderr?.pipe(openLog(), { end: false })
  child = server
  const startedAt = Date.now()
  server.once('exit', (code, signal) => {
    if (child === server) child = null
    info = null
    if (stopping) return
    openLog().write(`\n[engine stopped: code ${code}, signal ${signal}]\n`)
    quickCrashes = Date.now() - startedAt < 60_000 ? quickCrashes + 1 : 0
    if (quickCrashes >= MAX_QUICK_CRASHES) {
      lastError =
        'The mail engine keeps stopping. Its log is in Chatter’s data folder (mail-engine).'
      return
    }
    // Back, after a pause that grows if it keeps stopping.
    setTimeout(() => void ensure().catch(() => undefined), 1000 * 2 ** quickCrashes)
  })

  try {
    await waitForHealth(origin, server)
  } catch (error) {
    await stop()
    stopping = false
    throw error
  }
  lastError = null
  info = { origin, token }
  await adoptOldBridge(info)
  return info
}

/** The running engine, started if it isn't. */
function ensure() {
  if (info) return Promise.resolve(info)
  starting ??= start().finally(() => {
    starting = null
  })
  return starting
}

/* -------------------- Proton accounts of the earlier bridge ------------------- */

/**
 * Earlier builds had a Proton bridge of their own for this computer's mail
 * apps, with its accounts in one keychain-encrypted file. The engine's
 * bridge replaces it: each account is handed over as it was (session, sync
 * state, bridge password, so mail apps keep working) and the file goes once
 * they're all in. Until then it's tried again whenever the engine starts.
 *
 * While Proton Mail isn't offered (Proton limited an account signed in
 * through the bridge), the engine says so (409) and the file is kept as it
 * is, untouched, for when it is offered again.
 */
const oldVault = () => join(app.getPath('userData'), 'proton-bridge.bin')

async function adoptOldBridge(target: EngineInfo) {
  if (!existsSync(oldVault())) return
  try {
    const encrypted = await readFile(oldVault())
    const text = await safeStorage
      .decryptStringAsync(encrypted)
      .then((r) => r.result)
      // Written with the older, synchronous keychain call.
      .catch(() => safeStorage.decryptString(encrypted))
    const records = JSON.parse(text) as unknown[]
    for (const record of records) {
      const response = await fetch(`${target.origin}/api/mail/proton/adopt`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${target.token}`,
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify(record),
      })
      // Not offered just now: kept for later, quietly.
      if (response.status === 409) return
      if (!response.ok) throw new Error(`The mail engine refused an account (${response.status})`)
    }
    await rm(oldVault(), { force: true })
  } catch (error) {
    openLog().write(`\n[bringing over the earlier Proton bridge failed: ${String(error)}]\n`)
  }
}

/**
 * Whether there's anything on this computer yet (the engine has made its
 * database). The earlier bridge's file alone doesn't start the engine.
 */
const inUse = () => existsSync(databaseFile())

/** Asks the engine to stop, then makes it. */
export async function stopEngine() {
  stopping = true
  await stop()
}

async function stop() {
  const running = child
  if (!running) return
  stopping = true
  const exited = waitForExit(running)
  running.kill('SIGTERM')
  const timer = setTimeout(() => running.kill('SIGKILL'), STOP_WAIT_MS)
  await exited
  clearTimeout(timer)
  child = null
  info = null
}

/** At launch: only if mailboxes are kept here already (their mail apps and syncing need it). */
export function startEngineIfUsed() {
  if (inUse()) void ensure().catch((error) => console.warn('Mail engine did not start', error))
}

/* ----------------------------------- IPC ---------------------------------- */

type InfoReply = EngineInfo | { error: string } | null

/**
 * engine:info → where the engine is and its token. `start: false` (the
 * Email tab) only answers if there's something here already; `start: true`
 * (adding a mailbox here) starts it.
 */
export async function engineInfo(wanted: boolean): Promise<InfoReply> {
  if (!wanted && !inUse() && !info) return null
  if (lastError && !wanted) return { error: lastError }
  try {
    // Asked for on purpose: a fresh try, even after it gave up.
    if (wanted) quickCrashes = 0
    stopping = false
    return await ensure()
  } catch (error) {
    return { error: (error as Error).message }
  }
}

export function registerEngineIpc(fromApp: (event: IpcMainInvokeEvent) => boolean) {
  ipcMain.handle('engine:info', (event, options: unknown) =>
    fromApp(event) ? engineInfo(Boolean((options as { start?: unknown } | null)?.start)) : null
  )
}
