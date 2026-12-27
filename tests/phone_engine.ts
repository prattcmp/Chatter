import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { build } from 'vite'
import type { Post } from '#shared/mail/device/engine'
import { MailServerError, type Socket } from '#shared/mail/device/host'
import type { JobResults, MailJob } from '#shared/mail/device/jobs'
import type { Native } from '../mobile/engine/native.js'
import { nodeHost } from '#tests/device_host'

/** The script the iPhone app runs, as `pnpm mobile:sync` builds it. */
let built: Promise<string> | null = null
export function engineScript() {
  built ??= build({
    configFile: join(import.meta.dirname, '../mobile/engine/vite.config.ts'),
    logLevel: 'error',
    build: { write: false },
  }).then((result) => {
    const [bundle] = [result].flat() as { output: { code: string }[] }[]
    return bundle.output[0].code
  })
  return built
}

/** The engine answers like Swift: nothing is an exception, everything is a word. */
const kindOf = (error: unknown) => (error instanceof MailServerError ? error.kind : 'closed')

/**
 * The engine's script in a bare context: only what JavaScript itself has, as in
 * JavaScriptCore, and `native`, done by Node here and by MailEngine.swift there.
 */
export async function phoneEngine(
  post: Post = () => Promise.reject(new Error('Not asked')),
  /** The phone's file, which outlasts the script. */
  disk: { log: Uint8Array | null } = { log: null }
) {
  const { host } = nodeHost()
  const sockets = new Map<number, Socket>()
  let last = 0
  let context: object
  // Arrays from another context aren't its own, as Swift's always are.
  const own = (bytes: Uint8Array) => {
    const array = runInContext(`new Uint8Array(${bytes.length})`, context) as Uint8Array
    array.set(bytes)
    return array
  }
  const atStart = (bytes: Uint8Array) => {
    if (bytes.byteOffset || bytes.byteLength !== bytes.buffer.byteLength) {
      throw new Error('Swift would read this array from the start of its buffer')
    }
    return new Uint8Array(bytes)
  }
  const after = (work: Promise<unknown>, done: (problem: string | null) => void) =>
    void work.then(
      () => done(null),
      (error) => done(kindOf(error))
    )
  const native: Native = {
    connect: (name, port, secure, timeoutMs, done) =>
      void host.connect({ host: name, port, secure }, timeoutMs).then(
        (socket) => {
          sockets.set(++last, socket)
          done(null, last)
        },
        (error) => done(kindOf(error), 0)
      ),
    read: (id, timeoutMs, done) =>
      void sockets
        .get(id)!
        .read(timeoutMs)
        .then(
          (bytes) => done(null, bytes && own(bytes)),
          (error) => done(kindOf(error), null)
        ),
    write: (id, bytes, done) => after(sockets.get(id)!.write(atStart(bytes)), done),
    startTls: (id, done) => after(sockets.get(id)!.startTls(), done),
    close: (id) => sockets.get(id)?.close(),
    decode: (bytes, charset) => {
      try {
        return new TextDecoder(charset).decode(atStart(bytes))
      } catch (error) {
        if (error instanceof RangeError) return null
        throw error
      }
    },
    post: (operation, body, done) =>
      void post(operation, body).then(
        (reply) => done(null, reply.status, reply.body),
        () => done('closed', 0, '')
      ),
    readLog: () => disk.log && own(disk.log),
    appendLog: (bytes) => {
      disk.log = Buffer.concat([disk.log ?? new Uint8Array(), atStart(bytes)])
      return true
    },
    writeLog: (bytes) => {
      disk.log = bytes && atStart(bytes)
      return true
    },
    postForm: (url, form, done) =>
      void host.postForm(url, form).then(
        (reply) => done(null, reply.status, reply.body),
        (error) => done(kindOf(error), 0, '')
      ),
    api: (method, url, token, body, done) =>
      void host.api(method, url, token, body).then(
        (reply) => done(null, reply.status, reply.body),
        (error) => done(kindOf(error), 0, '')
      ),
    random: (length) => own(randomBytes(length)),
    seal: (key, iv, plaintext, ad) => {
      const cipher = createCipheriv('aes-256-gcm', atStart(key), atStart(iv))
      cipher.setAAD(atStart(ad))
      const sealed = [cipher.update(atStart(plaintext)), cipher.final(), cipher.getAuthTag()]
      return own(Buffer.concat(sealed))
    },
    open: (key, iv, sealed, ad) => {
      const bytes = atStart(sealed)
      const opening = createDecipheriv('aes-256-gcm', atStart(key), atStart(iv))
      opening.setAAD(atStart(ad))
      opening.setAuthTag(bytes.subarray(-16))
      try {
        return own(Buffer.concat([opening.update(bytes.subarray(0, -16)), opening.final()]))
      } catch {
        return null
      }
    },
  }
  context = createContext({ native })
  runInContext(await engineScript(), context)
  const { runMail } = context as {
    runMail(
      job: string,
      apps: string,
      done: (problem: string | null, result: string | null, refreshToken: string | null) => void
    ): void
  }
  return {
    context,
    run: <J extends MailJob>(job: J) =>
      new Promise<JobResults[J['kind']]>((resolve, reject) =>
        runMail(JSON.stringify(job), '{}', (problem, result) =>
          problem === null ? resolve(JSON.parse(result!)) : reject(new Error(problem))
        )
      ),
  }
}
