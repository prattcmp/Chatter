import net from 'node:net'
import tls from 'node:tls'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { type Host, MailServerError, type Socket } from '#shared/mail/device/host'

/** The certificate Hoodiecrow comes with, made for localhost: for test servers only. */
const folder = join(dirname(createRequire(import.meta.url).resolve('hoodiecrow-imap')), 'cert')
const read = (name: string) => {
  for (const at of [folder, join(folder, '..', '..', 'cert')]) {
    try {
      return readFileSync(join(at, name))
    } catch {}
  }
  throw new Error(`Hoodiecrow has no ${name}`)
}
export const testCertificate = { key: read('server.key'), cert: read('server.crt') }

function failure(error: NodeJS.ErrnoException) {
  const about = `${error.code} ${error.message}`
  if (/ENOTFOUND|EAI_AGAIN/.test(about)) return new MailServerError('address')
  if (/ECONNREFUSED|EHOSTUNREACH/.test(about)) return new MailServerError('refused')
  if (/CERT|SELF_SIGNED|SSL|ERR_TLS|EPROTO/.test(about)) return new MailServerError('tls')
  return new MailServerError('closed')
}

/** What the iPhone app gives the mail code (MailEngine.swift), with Node's own sockets. */
class NodeSocket implements Socket {
  private chunks: Uint8Array[] = []
  private wake: (() => void) | null = null
  private ended = false
  private error: MailServerError | null = null
  /** Everything sent, for checking what goes out before the connection is encrypted. */
  sent = ''

  constructor(
    private socket: net.Socket,
    private name: string
  ) {
    this.listen()
  }

  private listen() {
    const wake = () => this.wake?.()
    this.socket.on('data', (chunk) => {
      this.chunks.push(new Uint8Array(chunk as Buffer))
      wake()
    })
    this.socket.on('end', () => ((this.ended = true), wake()))
    this.socket.on('close', () => ((this.ended = true), wake()))
    this.socket.on('error', (error) => ((this.error = failure(error)), wake()))
  }

  async read(timeoutMs: number) {
    const until = Date.now() + timeoutMs
    while (!this.chunks.length) {
      if (this.error) throw this.error
      if (this.ended) return null
      const left = until - Date.now()
      if (left <= 0) throw new MailServerError('timeout')
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left)
        this.wake = () => (clearTimeout(timer), resolve())
      })
    }
    return this.chunks.shift()!
  }

  write(bytes: Uint8Array) {
    if (!(this.socket instanceof tls.TLSSocket)) this.sent += Buffer.from(bytes).toString('latin1')
    return new Promise<void>((resolve, reject) =>
      this.socket.write(bytes, (error) => (error ? reject(failure(error)) : resolve()))
    )
  }

  async startTls() {
    this.socket.removeAllListeners('data')
    this.socket = await secured({ socket: this.socket }, this.name)
    this.listen()
  }

  close() {
    this.socket.destroy()
  }
}

function secured(options: tls.ConnectionOptions, name: string) {
  return new Promise<tls.TLSSocket>((resolve, reject) => {
    const socket = tls.connect({ ...options, servername: name, ca: testCertificate.cert }, () =>
      resolve(socket)
    )
    socket.once('error', (error) => reject(failure(error)))
  })
}

/** `opened`: every connection made, newest last. */
export function nodeHost() {
  const opened: NodeSocket[] = []
  const host: Host = {
    async connect({ host: name, port, secure }) {
      const socket = secure
        ? await secured({ host: name, port }, name)
        : await new Promise<net.Socket>((resolve, reject) => {
            const plain = net.connect(port, name, () => resolve(plain))
            plain.once('error', (error) => reject(failure(error)))
          })
      const connection = new NodeSocket(socket, name)
      opened.push(connection)
      return connection
    },
    decode(bytes, charset) {
      try {
        return new TextDecoder(charset).decode(bytes)
      } catch {
        return new TextDecoder('windows-1252').decode(bytes)
      }
    },
  }
  return { host, opened }
}
