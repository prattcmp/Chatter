/**
 * Fetching and sending mail on a person's own device, with no help from the
 * Chatter server.
 *
 * The code in this folder speaks IMAP and SMTP and reads and writes messages.
 * It's plain TypeScript that leans on nothing but this file's `Host`, which
 * each device provides: in the iPhone app Swift does (MailEngine.swift), in
 * tests Node does. That keeps what can't be tested without an iPhone small.
 */

export type Endpoint = {
  host: string
  port: number
  /** TLS from the first byte. Without it, the connection must be upgraded before signing in. */
  secure: boolean
}

/** One connection to a mail server. */
export interface Socket {
  /** The next bytes, or null once the server has closed. Rejects with a MailServerError. */
  read(timeoutMs: number): Promise<Uint8Array | null>
  write(bytes: Uint8Array): Promise<void>
  /** Goes on over TLS (STARTTLS), checking the certificate against the host it connected to. */
  startTls(): Promise<void>
  close(): void
}

export interface Host {
  /** Connects; with `secure`, only to a server whose certificate is good for its name. */
  connect(endpoint: Endpoint, timeoutMs: number): Promise<Socket>
  /** Text in any of the character sets mail comes in. Unknown ones are read as Latin-1. */
  decode(bytes: Uint8Array, charset: string): string
  /** An HTTPS POST of a form, to a provider's sign-in. Rejects with a MailServerError when nothing answers. */
  postForm(url: string, form: string): Promise<{ status: number; body: string }>
  /** JSON over HTTPS, to Gmail's or Microsoft's own service, as the person `token` is for. */
  api(
    method: string,
    url: string,
    token: string,
    body: string | null
  ): Promise<{ status: number; body: string }>
}

/**
 * What went wrong with a mail server:
 *
 * - auth: it didn't accept the sign-in;
 * - signed-out: Google or Microsoft (`said`) ended this device's sign-in;
 * - address: there's no server by that name;
 * - refused: nothing answers there;
 * - tls: no secure connection, or the certificate isn't right;
 * - timeout, closed: it stopped answering;
 * - said: it refused something, and said why (`said`);
 * - protocol: it answered with something that isn't mail.
 */
export type MailServerErrorKind =
  'auth' | 'signed-out' | 'address' | 'refused' | 'tls' | 'timeout' | 'closed' | 'said' | 'protocol'

export class MailServerError extends Error {
  name = 'MailServerError'
  kind: MailServerErrorKind
  /** The server's own words. */
  said: string
  /** SMTP: its status code. */
  status: number | null

  constructor(kind: MailServerErrorKind, said = '', status: number | null = null) {
    super(said ? `${kind}: ${said}` : kind)
    this.kind = kind
    this.said = said
    this.status = status
  }
}

/** What to tell the person, as the server's own mailServerProblem does. */
export function mailProblem(error: unknown, kind: 'incoming' | 'outgoing'): string {
  if (!(error instanceof MailServerError)) {
    return `the ${kind} server had a problem. Try again in a moment.`
  }
  switch (error.kind) {
    case 'auth':
      return `the ${kind} server didn't accept the user name or password. Some providers need an app password.`
    case 'signed-out':
      return `${error.said} signed this device out. Sign in again in Settings → Email → Accounts.`
    case 'address':
      return `there's no ${kind} server at that address. Check its name in Settings → Email → Accounts.`
    case 'refused':
      return `the ${kind} server isn't answering. Check its address and port in Settings → Email → Accounts.`
    case 'tls':
      return `a secure connection to the ${kind} server didn't work. Check its port and "Use TLS" in Settings → Email → Accounts.`
    case 'timeout':
      return `the ${kind} server took too long to answer. Try again in a moment.`
    case 'closed':
      return `the connection to the ${kind} server was lost. Try again in a moment.`
    case 'said':
      return `the ${kind} server said: ${error.said.replace(/\s+/g, ' ').trim().slice(0, 300)}`
    case 'protocol':
      return `the ${kind} server had a problem. Try again in a moment.`
  }
}

/** How a mailbox signs in: a password, or an OAuth access token (XOAUTH2). */
export type Login = { user: string; password: string } | { user: string; accessToken: string }

/** The XOAUTH2 answer to a sign-in, in base64. */
export const xoauth2 = (user: string, accessToken: string) =>
  base64(ascii(`user=${user}\x01auth=Bearer ${accessToken}\x01\x01`))

/** RFC 4616: user and password together, in base64. */
export const saslPlain = (user: string, password: string) =>
  base64(new TextEncoder().encode(`\0${user}\0${password}`))

/* ---------------------------------- Bytes --------------------------------- */

/** One character per byte: for protocol text, which is ASCII. */
export function latin1(bytes: Uint8Array) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return out
}

export function ascii(text: string) {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff
  return out
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const VALUES = new Int8Array(256).fill(-1)
for (let i = 0; i < 64; i++) VALUES[ALPHABET.charCodeAt(i)] = i
// The URL-safe alphabet too: some senders use it.
VALUES['-'.charCodeAt(0)] = 62
VALUES['_'.charCodeAt(0)] = 63

/** Standard base64, padded. */
export function base64(bytes: Uint8Array) {
  const parts: string[] = []
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    out += ALPHABET[n >> 18] + ALPHABET[(n >> 12) & 63]
    out += i + 1 < bytes.length ? ALPHABET[(n >> 6) & 63] : '='
    out += i + 2 < bytes.length ? ALPHABET[n & 63] : '='
    if (out.length > 0x8000) {
      parts.push(out)
      out = ''
    }
  }
  return parts.join('') + out
}

/** Reads base64 the way mail needs it read: line breaks, stray characters and lost padding are fine. */
export function fromBase64(bytes: Uint8Array) {
  const out = new Uint8Array(Math.floor((bytes.length * 3) / 4) + 3)
  let length = 0
  let held = 0
  let bits = 0
  for (const byte of bytes) {
    const value = VALUES[byte]
    if (value < 0) {
      // Padding ends a run. Some senders join several runs together.
      if (byte === 0x3d) {
        held = 0
        bits = 0
      }
      continue
    }
    held = ((held << 6) | value) & 0xffffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[length++] = (held >> bits) & 0xff
    }
  }
  return out.slice(0, length)
}

export function joinBytes(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** Reads lines and counted bytes from a socket. */
export class Reader {
  private socket: Socket
  private timeoutMs: number
  private chunks: Uint8Array[] = []
  private held = 0

  constructor(socket: Socket, timeoutMs: number) {
    this.socket = socket
    this.timeoutMs = timeoutMs
  }

  private async more() {
    const chunk = await this.socket.read(this.timeoutMs)
    if (!chunk) throw new MailServerError('closed')
    if (!chunk.length) return
    this.chunks.push(chunk)
    this.held += chunk.length
  }

  /** Anything that came and wasn't read. */
  get waiting() {
    return this.held
  }

  /** Exactly `count` bytes. */
  async bytes(count: number) {
    while (this.held < count) await this.more()
    const out = new Uint8Array(count)
    let offset = 0
    while (offset < count) {
      const chunk = this.chunks[0]
      const take = Math.min(chunk.length, count - offset)
      out.set(chunk.subarray(0, take), offset)
      offset += take
      if (take === chunk.length) this.chunks.shift()
      else this.chunks[0] = chunk.subarray(take)
    }
    this.held -= count
    return out
  }

  /** A line, without its line break. */
  async line(limit: number) {
    let before = 0
    let index = 0
    for (;;) {
      for (; index < this.chunks.length; index++) {
        const at = this.chunks[index].indexOf(0x0a)
        if (at >= 0) {
          const line = await this.bytes(before + at + 1)
          const end = line.length > 1 && line[line.length - 2] === 0x0d ? 2 : 1
          return line.subarray(0, line.length - end)
        }
        before += this.chunks[index].length
      }
      if (before > limit) throw new MailServerError('protocol', 'A line that never ends')
      await this.more()
    }
  }
}
