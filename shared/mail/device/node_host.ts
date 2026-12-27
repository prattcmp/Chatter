import net from 'node:net'
import tls from 'node:tls'
import { OAUTH_PROVIDERS } from '../oauth_providers.js'
import { API_ORIGINS } from './vacation.js'
import { type Host, MailServerError, type Socket } from './host.js'

/**
 * What the mail code needs, from Node: for the desktop app
 * (desktop/mail_worker), and the tests. The iPhone's is MailEngine.swift.
 */
function failure(error: NodeJS.ErrnoException) {
  const about = `${error.code} ${error.message}`
  if (/ENOTFOUND|EAI_AGAIN/.test(about)) return new MailServerError('address')
  if (/ECONNREFUSED|EHOSTUNREACH/.test(about)) return new MailServerError('refused')
  if (/CERT|SELF_SIGNED|SSL|ERR_TLS|EPROTO/.test(about)) return new MailServerError('tls')
  return new MailServerError('closed')
}

export class NodeSocket implements Socket {
  private chunks: Uint8Array[] = []
  private wake: (() => void) | null = null
  private ended = false
  private error: MailServerError | null = null
  /** Everything sent before the connection was encrypted: for the tests, which check it. */
  sent = ''

  private socket: net.Socket
  private name: string
  private ca: Buffer | undefined

  constructor(socket: net.Socket, name: string, ca?: Buffer) {
    this.socket = socket
    this.name = name
    this.ca = ca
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
    this.socket = await secured({ socket: this.socket, ca: this.ca }, this.name)
    this.listen()
  }

  close() {
    this.socket.destroy()
  }
}

/**
 * A name goes out as SNI; an IP address can't (Node 26 throws), so its
 * certificate is checked against that address instead, also after STARTTLS,
 * where Node wouldn't know it.
 */
function secured(options: tls.ConnectionOptions, name: string) {
  const naming: tls.ConnectionOptions = net.isIP(name)
    ? { checkServerIdentity: (_, cert) => tls.checkServerIdentity(name, cert) }
    : { servername: name }
  return new Promise<tls.TLSSocket>((resolve, reject) => {
    const socket = tls.connect({ ...options, ...naming }, () => {
      socket.setTimeout(0)
      resolve(socket)
    })
    giveUp(socket, reject)
  })
}

/** `ca`: trusts this certificate too, and `opened` is told every connection: both for tests. */
export function nodeHost(
  options: { ca?: Buffer; opened?: (socket: NodeSocket) => void } = {}
): Host {
  return {
    async connect({ host: name, port, secure }, timeoutMs) {
      const connecting = secure
        ? secured({ host: name, port, ca: options.ca, timeout: timeoutMs }, name)
        : plain(name, port, timeoutMs)
      const socket = await connecting
      const connection = new NodeSocket(socket, name, options.ca)
      options.opened?.(connection)
      return connection
    },
    decode(bytes, charset) {
      try {
        return new TextDecoder(charset).decode(bytes)
      } catch {
        return new TextDecoder('windows-1252').decode(bytes)
      }
    },
    async postForm(url, form) {
      if (!SIGN_IN_HOSTS.includes(new URL(url).origin)) throw new MailServerError('refused')
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: form,
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
        })
        return { status: response.status, body: await response.text() }
      } catch {
        throw new MailServerError('closed')
      }
    },
    async api(method, url, token, body) {
      if (!API_ORIGINS.includes(new URL(url).origin)) throw new MailServerError('refused')
      try {
        const response = await fetch(url, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(body !== null && { 'Content-Type': 'application/json' }),
          },
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
        })
        return { status: response.status, body: await response.text() }
      } catch {
        throw new MailServerError('closed')
      }
    },
  }
}

const SIGN_IN_HOSTS = Object.values(OAUTH_PROVIDERS).map(({ tokenUrl }) => new URL(tokenUrl).origin)

function plain(name: string, port: number, timeoutMs: number) {
  return new Promise<net.Socket>((resolve, reject) => {
    const socket = net.connect({ host: name, port, timeout: timeoutMs }, () => {
      socket.setTimeout(0)
      resolve(socket)
    })
    giveUp(socket, reject)
  })
}

/** Only until it's connected: after that, each read has its own time. */
function giveUp(socket: net.Socket, reject: (error: Error) => void) {
  socket.once('timeout', () => {
    socket.destroy()
    reject(new MailServerError('timeout'))
  })
  socket.once('error', (error) => reject(failure(error)))
}
