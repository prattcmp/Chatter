/**
 * What the mail code needs (shared/mail/device/host.ts), on the website: a
 * connection through the Chatter server that the Chatter server can't read.
 *
 * libcurl.js does the encryption, in the browser, and checks that the mail
 * server's certificate is good for its name. It's the only thing here that
 * knows of that library; the README says how to take both out.
 *
 * What the library leaves to its user, and this file sees to:
 * - it doesn't say when something wasn't sent. Each piece is small enough to
 *   go whole (one TLS record), and counted as it comes out encrypted;
 * - it opens its connections itself, so each is given the one made for it;
 * - it can't be told to stop while it's still agreeing on a key.
 */
import { type Host, MailServerError, type Socket } from '../device/host.js'
import { Inlet, type OpenPipe, type Pipe } from './pipe.js'

/** What's used of libcurl.js. */
export type TlsLibrary = {
  transport: unknown
  set_websocket(url: string): void
  TLSSocket: new (host: string, port: number, options: object) => TlsConnection
}

type TlsConnection = {
  onopen: () => void
  onmessage: (bytes: Uint8Array | null | undefined) => void
  onclose: () => void
  onerror: (code: number) => void
  send(bytes: Uint8Array): void
  close(): void
}

/** Well under a TLS record (16 KB), so the library sends each piece whole. */
const PIECE = 8 * 1024
/** Handed over before waiting for it to have gone. */
const AHEAD = 1024 * 1024

/** The connection the library is about to ask for, what comes in on it, and how many bytes it sent. */
type Line = { pipe: Pipe; inlet: Inlet; sent: number }
let next: Line | null = null
/** One at a time, so none gets another's connection. */
let turn: Promise<unknown> = Promise.resolve()

/** A stand-in for the WebSocket that the library talks through. */
class Transport {
  readonly CONNECTING = 0
  readonly OPEN = 1
  readonly CLOSING = 2
  readonly CLOSED = 3
  readyState = 0
  binaryType = 'arraybuffer'
  onopen: ((event: object) => void) | null = null
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null
  onclose: ((event: object) => void) | null = null
  onerror: ((event: object) => void) | null = null
  private line: Line

  constructor() {
    if (!next) throw new Error('No connection was made for this.')
    this.line = next
    next = null
    setTimeout(() => {
      if (this.readyState !== this.CONNECTING) return
      this.readyState = this.OPEN
      this.onopen?.({})
      this.line.inlet.listen(
        (bytes) => this.onmessage?.({ data: bytes.slice().buffer as ArrayBuffer }),
        () => {
          this.readyState = this.CLOSED
          this.onclose?.({ code: 1000 })
        }
      )
    })
  }

  send(data: ArrayBuffer | Uint8Array) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
    this.line.sent += bytes.length
    this.line.pipe.send(bytes)
  }

  close() {
    if (this.readyState >= this.CLOSING) return
    this.readyState = this.CLOSED
    this.line.pipe.close()
  }
}

class TunnelSocket implements Socket {
  private chunks: Uint8Array[] = []
  private wake: (() => void) | null = null
  private ended = false
  private error: MailServerError | null = null
  private secure: { connection: TlsConnection; line: Line } | null = null

  private library: TlsLibrary
  private pipe: Pipe
  private name: string
  private port: number

  constructor(library: TlsLibrary, pipe: Pipe, name: string, port: number) {
    this.library = library
    this.pipe = pipe
    this.name = name
    this.port = port
  }

  private heard = (bytes: Uint8Array) => {
    this.chunks.push(bytes)
    this.wake?.()
  }

  private over = () => {
    this.ended = true
    this.wake?.()
  }

  /** Before the connection is encrypted (STARTTLS): only the words that lead up to it. */
  openly() {
    this.pipe.listen(this.heard, this.over)
    return this
  }

  async startTls(timeoutMs = 15_000) {
    // Said in the open, so it could have been anyone.
    if (this.chunks.length) throw new MailServerError('tls', 'Data before the secure connection')
    // From here on, what comes is only for the library to decrypt. Never read as it is.
    const inlet = new Inlet()
    this.pipe.listen(
      (bytes) => inlet.push(bytes),
      () => inlet.end()
    )
    const before = turn
    let done!: () => void
    turn = new Promise<void>((resolve) => (done = resolve))
    await before
    try {
      await this.encrypt(inlet, timeoutMs)
    } catch (error) {
      this.pipe.close()
      throw error
    } finally {
      next = null
      done()
    }
  }

  private encrypt(inlet: Inlet, timeoutMs: number) {
    return new Promise<void>((resolve, reject) => {
      const line: Line = { pipe: this.pipe, inlet, sent: 0 }
      next = line
      this.library.transport = Transport
      // Never opened: the transport above takes its place.
      this.library.set_websocket('ws://tunnel.invalid/')
      const connection = new this.library.TLSSocket(this.name, this.port, {})
      const timer = setTimeout(() => {
        reject(new MailServerError('timeout'))
        // Not connection.close(): halfway, that leaves the library working on
        // memory it gave back. With the line gone it gives up by itself.
        inlet.end()
      }, timeoutMs)
      connection.onopen = () => {
        clearTimeout(timer)
        // Encrypted, but over another connection than this one: never.
        if (next === line || !line.sent) {
          connection.close()
          return reject(new MailServerError('tls'))
        }
        this.secure = { connection, line }
        resolve()
      }
      connection.onmessage = (bytes) => bytes?.length && this.heard(bytes)
      connection.onclose = () => {
        clearTimeout(timer)
        reject(new MailServerError('tls'))
        this.over()
      }
      connection.onerror = () => {
        clearTimeout(timer)
        reject(new MailServerError('tls'))
        this.error ??= new MailServerError('closed')
        this.over()
      }
    })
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

  async write(bytes: Uint8Array) {
    if (!this.secure) {
      this.pipe.send(bytes)
      return this.pipe.flushed()
    }
    const { connection, line } = this.secure
    for (let at = 0; at < bytes.length; at += PIECE) {
      if (this.error || this.ended) throw new MailServerError('closed')
      const piece = bytes.subarray(at, at + PIECE)
      const before = line.sent
      connection.send(piece)
      if (line.sent < before + piece.length) {
        // Not all of it came out. Nothing after it may go.
        this.close()
        throw (this.error = new MailServerError('closed'))
      }
      if ((at + PIECE) % AHEAD === 0) await this.pipe.flushed()
    }
    await this.pipe.flushed()
  }

  close() {
    if (this.secure) this.secure.connection.close()
    this.pipe.close()
    this.over()
  }
}

/** `library` must have been loaded. */
export function tunnelHost(library: TlsLibrary, open: OpenPipe): Host {
  return {
    async connect({ host: name, port, secure }, timeoutMs) {
      const pipe = await open(name, port, timeoutMs)
      const socket = new TunnelSocket(library, pipe, name, port)
      if (!secure) return socket.openly()
      await socket.startTls(timeoutMs)
      return socket
    },
    decode(bytes, charset) {
      try {
        return new TextDecoder(charset).decode(bytes)
      } catch {
        return new TextDecoder('windows-1252').decode(bytes)
      }
    },
    // Google and Microsoft have services of their own that a page can use (website_mail.ts).
    postForm: () => Promise.reject(new MailServerError('refused')),
    api: () => Promise.reject(new MailServerError('refused')),
  }
}
