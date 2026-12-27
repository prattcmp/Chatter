/**
 * One running Proton Mail Bridge: Proton's own program, started by Chatter in
 * a folder of its own and stopped with it. Chatter talks to it over the
 * private socket that Bridge's own window would use (bridge_client.ts), and
 * fetches and sends mail over its IMAP and SMTP ports, on this machine only.
 *
 * What another process needs to reach those (`node ace mail:sync`) is in
 * the folder while Bridge runs: its ports, and the certificate to insist on.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join, resolve as absolute } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  BridgeClient,
  type BridgeEvent,
  type BridgePorts,
  type LoginEvent,
} from '#services/mail/proton_mail/bridge_client'
import type { bridgeKeys } from '#services/mail/proton_mail/bridge_keys'

/** Where to reach a running Bridge, and the one certificate to take there. */
export type BridgeAddress = BridgePorts & { certificate: string }

export class BridgeNotRunning extends Error {
  constructor() {
    super('Proton Mail Bridge isn’t running')
  }
}

type Log = (level: 'info' | 'warn', message: string, error?: unknown) => void

const START_TIMEOUT = 60_000
/** Between tries when it stops by itself. */
const LONGEST_WAIT = 5 * 60_000

/** Bridge gets its own surroundings: none of Chatter's settings, which hold secrets. */
const PASSED_ON = [
  ...['PATH', 'LANG', 'LC_ALL', 'TZ', 'SSL_CERT_FILE', 'SSL_CERT_DIR'],
  ...['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy'],
]

const addressFile = (folder: string) => join(folder, 'address.json')

/** Where the Bridge of a folder is now. Not running: it says so. */
export async function bridgeAddress(folder: string): Promise<BridgeAddress> {
  try {
    return JSON.parse(await readFile(addressFile(folder), 'utf8')) as BridgeAddress
  } catch {
    throw new BridgeNotRunning()
  }
}

async function freePort() {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as { port: number }
  await new Promise((resolve) => server.close(resolve))
  return port
}

/**
 * The right to run a folder's Bridge, for one process at a time: a second one
 * would take the folder from under the first's. It's a socket that only exists
 * in the kernel, so it goes with its process, however that ends. Null: taken.
 * (Linux only, which is where Bridge runs like this.)
 */
export async function holdFolder(folder: string) {
  if (process.platform !== 'linux') return { release() {} }
  const name = createHash('sha256').update(absolute(folder)).digest('hex')
  const server = createServer((socket) => socket.destroy())
  const free = await new Promise<boolean>((done, fail) => {
    server.once('error', (error: NodeJS.ErrnoException) =>
      error.code === 'EADDRINUSE' ? done(false) : fail(error)
    )
    server.listen(`\0chatter-bridge-${name}`, () => done(true))
  })
  if (!free) return null
  server.unref()
  return { release: () => void server.close() }
}

type BringingIn = Extract<BridgeEvent, { type: 'bringing-in' }>
type Events = { 'login': [LoginEvent]; 'bringing-in': [BringingIn]; 'ready': []; 'down': [] }

export default class BridgeProcess extends EventEmitter<Events> {
  private child: ChildProcess | null = null
  private current: BridgeClient | null = null
  private stopping = false
  private running: Promise<void> | null = null
  private wake = new AbortController()

  constructor(
    private options: {
      /** Bridge's own program, "bridge". */
      program: string
      /** Its folder: everything Bridge keeps is in there. */
      folder: string
      /** What the key to its store is locked with. */
      passphrase: string
      keys: typeof bridgeKeys
      log: Log
    }
  ) {
    super()
  }

  /** To talk to it, while it runs. */
  get client() {
    if (!this.current) throw new BridgeNotRunning()
    return this.current
  }

  get up() {
    return this.current !== null
  }

  /** Runs it from now on: again when it stops by itself. */
  start() {
    this.stopping = false
    this.wake = new AbortController()
    this.running ??= this.keepRunning().finally(() => (this.running = null))
  }

  /** Until it's up, but no longer than `timeout`. */
  async untilUp(timeout = START_TIMEOUT) {
    if (this.up) return
    await new Promise<void>((resolve, reject) => {
      const late = setTimeout(() => {
        this.off('ready', done)
        reject(new BridgeNotRunning())
      }, timeout)
      const done = () => {
        clearTimeout(late)
        resolve()
      }
      this.once('ready', done)
    })
  }

  async stop() {
    this.stopping = true
    this.wake.abort()
    await this.end()
    await this.running
  }

  /** Ends it, for keepRunning() to start it again. */
  async restart() {
    await this.end()
  }

  private async end() {
    const { child } = this
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const gone = new Promise((resolve) => child.once('close', resolve))
    // Asked nicely first: it writes away what it was doing.
    await this.current?.quit().catch(() => undefined)
    if (!this.current) child.kill('SIGTERM')
    const late = setTimeout(() => child.kill('SIGKILL'), 7_000)
    await gone
    clearTimeout(late)
  }

  private async keepRunning() {
    let wait = 1000
    let waiting = false
    while (!this.stopping) {
      const hold = await holdFolder(this.options.folder)
      if (!hold) {
        // An older one that's on its way out, say: this one takes over then.
        if (!waiting) this.options.log('info', 'Another process runs Proton Mail Bridge: waiting')
        waiting = true
        await sleep(2000, undefined, { signal: this.wake.signal }).catch(() => undefined)
        continue
      }
      waiting = false
      const started = Date.now()
      try {
        await this.run().finally(() => hold.release())
        this.options.log('info', 'Proton Mail Bridge stopped')
      } catch (error) {
        if (!this.stopping) this.options.log('warn', 'Proton Mail Bridge stopped', error)
      }
      if (this.stopping) return
      wait = Date.now() - started > 60_000 ? 1000 : Math.min(wait * 2, LONGEST_WAIT)
      await sleep(wait, undefined, { signal: this.wake.signal }).catch(() => undefined)
    }
  }

  /** One run, from start to end. */
  private async run() {
    const { folder, program, passphrase, log } = this.options
    const config = join(folder, 'config')
    const socketFile = join(config, 'protonmail', 'bridge-v3', 'grpcServerConfig.json')
    const base: NodeJS.ProcessEnv = Object.fromEntries(
      PASSED_ON.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))
    )
    const env: NodeJS.ProcessEnv = {
      ...base,
      HOME: folder,
      XDG_CONFIG_HOME: config,
      XDG_DATA_HOME: join(folder, 'data'),
      XDG_CACHE_HOME: join(folder, 'cache'),
      TMPDIR: join(folder, 'tmp'),
      // After a crash it would start itself again, out of reach and with its
      // keys locked. It thinks it has done that often enough: Chatter does it.
      BRIDGE_CRASH_COUNT: '10',
      // Its keys are in `pass`, and never in whatever a desktop here has.
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null',
    }
    await mkdir(folder, { recursive: true, mode: 0o700 })
    await chmod(folder, 0o700)
    for (const each of ['config', 'data', 'cache']) {
      await mkdir(join(folder, each), { recursive: true, mode: 0o700 })
    }
    // Sockets from last time.
    await rm(env.TMPDIR!, { recursive: true, force: true })
    await mkdir(env.TMPDIR!, { mode: 0o700 })
    await rm(socketFile, { force: true })
    await rm(addressFile(folder), { force: true })

    const keys = this.options.keys(folder, passphrase, env)
    await keys.unlock()
    let client: BridgeClient | null = null
    let child: ChildProcess | null = null
    try {
      if (this.stopping) return
      // Quiet: what it says in full names accounts. Its own log is in its folder.
      child = spawn(program, ['--grpc', '--no-window', '--log-level', 'warn'], {
        env: { ...env, ...keys.vars },
        cwd: folder,
        stdio: 'ignore',
      })
      this.child = child
      const over = new Promise<never>((_, reject) => {
        child!.once('error', reject)
        child!.once('close', (code, signal) =>
          reject(new Error(`Bridge ended (${signal ?? `code ${code}`})`))
        )
      })
      over.catch(() => undefined)

      const events = new EventEmitter()
      const loaded = new Promise<void>((resolve, reject) => {
        events.on('event', (event: BridgeEvent) => {
          if (event.type === 'loaded') resolve()
          if (event.type === 'no-keychain') {
            reject(new Error('Bridge has nowhere safe to keep its keys'))
          }
        })
      })
      loaded.catch(() => undefined)
      const { socket, certificate, token } = await Promise.race([this.socketOf(socketFile), over])
      client = new BridgeClient({ socket, certificate, token })
      const stream = client
        .events((event) => {
          events.emit('event', event)
          if (event.type === 'login') this.emit('login', event.event)
          if (event.type === 'bringing-in') this.emit('bringing-in', event)
          if (event.type === 'port-taken') this.movePorts(client!)
          if (event.type === 'outdated') {
            log('warn', 'Proton wants a newer Proton Mail Bridge: update it on this server')
          }
        })
        .catch((error) => {
          throw new Error('Bridge stopped answering', { cause: error })
        })
      stream.catch(() => undefined)
      const ended = Promise.race([over, stream])
      ended.catch(() => undefined)

      const started = (async () => {
        await client.ready()
        await client.quietly()
        await loaded
        await this.moving
        await this.publish(client)
      })()
      const late = sleep(START_TIMEOUT, undefined, { ref: false }).then(() => {
        throw new Error('Bridge took too long to start')
      })
      late.catch(() => undefined)
      await Promise.race([started, ended, late])
      // It has read its key: nothing needs the passphrase until the next start.
      await keys.lock()

      this.current = client
      log('info', 'Proton Mail Bridge is running')
      this.emit('ready')
      await ended
    } finally {
      const wasUp = this.up
      this.current = null
      if (wasUp) this.emit('down')
      client?.close()
      await rm(addressFile(folder), { force: true })
      await keys.lock()
      if (child && child.exitCode === null && child.signalCode === null && child.pid) {
        const gone = new Promise((resolve) => child!.once('close', resolve))
        // Closing the stream has told it to stop. It gets a moment to.
        const late = setTimeout(() => child!.kill('SIGKILL'), 7_000)
        await gone
        clearTimeout(late)
      }
      this.child = null
    }
  }

  /** Bridge writes where its socket is, the socket's certificate and a token, once it listens. */
  private async socketOf(file: string) {
    const until = Date.now() + START_TIMEOUT
    while (Date.now() < until && !this.stopping) {
      try {
        const written = JSON.parse(await readFile(file, 'utf8'))
        return {
          socket: String(written.fileSocketPath),
          certificate: String(written.cert),
          token: String(written.token),
        }
      } catch {
        await sleep(100)
      }
    }
    throw new Error('Bridge didn’t open its socket')
  }

  /** Writes down where it is, for whoever fetches and sends mail. */
  private async publish(client: BridgeClient) {
    const { folder } = this.options
    const out = join(folder, 'tmp', 'certificate')
    await rm(out, { recursive: true, force: true })
    await mkdir(out, { mode: 0o700 })
    await client.exportCertificate(out)
    // It writes the certificate, then its key, which nobody here needs.
    const written = async (name: string) => {
      for (let tries = 0; tries < 100; tries++) {
        const text = await readFile(join(out, name), 'utf8').catch(() => '')
        if (text.includes('-----END')) return text
        await sleep(50)
      }
      throw new Error('Bridge didn’t give its certificate')
    }
    const certificate = await written('cert.pem')
    await written('key.pem')
    await rm(out, { recursive: true, force: true })
    const address: BridgeAddress = { ...(await client.ports()), certificate }
    await writeFile(addressFile(folder), JSON.stringify(address), { mode: 0o600 })
  }

  private moving: Promise<void> | null = null

  /** Something else has a port it wanted: two others then. It remembers them. */
  private movePorts(client: BridgeClient) {
    // Both can be taken: once is enough.
    this.moving ??= (async () => {
      await client.setPorts({ imapPort: await freePort(), smtpPort: await freePort() })
      await sleep(1000)
      if (this.up) await this.publish(client)
    })()
      .catch((error) => this.options.log('warn', 'No ports for Proton Mail Bridge', error))
      .finally(() => (this.moving = null))
  }
}
