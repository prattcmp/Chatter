/**
 * Sends one message through a mailbox's own SMTP server, from a person's own
 * device. Like the IMAP client beside it, it never signs in, or sends
 * anything, on a connection that isn't encrypted.
 */
import {
  type Endpoint,
  type Host,
  type Login,
  MailServerError,
  Reader,
  type Socket,
  ascii,
  base64,
  joinBytes,
  latin1,
  saslPlain,
  xoauth2,
} from './host.js'

const CONNECT_MS = 15_000
const ANSWER_MS = 60_000
/** Servers may check a message for a while before they take it (RFC 5321 allows ten minutes). */
const ACCEPT_MS = 5 * 60_000
const MAX_LINE = 64 * 1024

type Reply = { code: number; lines: string[] }

export type Envelope = { from: string; to: string[] }

/**
 * Whether anyone may have got it. A message that's refused went to no one.
 * One whose answer was lost may have gone, so sending it again could send it twice.
 */
export class SendUnknownError extends MailServerError {
  name = 'SendUnknownError'
}

/** Sends `raw` (CRLF lines, no Bcc). Refused for one recipient, it goes to none. */
export async function sendMail(
  host: Host,
  endpoint: Endpoint,
  login: Login | null,
  envelope: Envelope,
  raw: Uint8Array
) {
  const session = await openSmtp(host, endpoint, login)
  try {
    await session.send(envelope, raw)
  } finally {
    session.close()
  }
}

/** Connects and signs in, sending nothing: to check a mailbox's settings. */
export async function checkSmtp(host: Host, endpoint: Endpoint, login: Login | null) {
  const session = await openSmtp(host, endpoint, login)
  session.close()
}

/** Connects and signs in. Whoever asks closes it. */
export async function openSmtp(host: Host, endpoint: Endpoint, login: Login | null) {
  const session = new Session(await host.connect(endpoint, CONNECT_MS))
  try {
    await session.start(endpoint.secure)
    if (login) await session.signIn(login)
    return session
  } catch (error) {
    session.close()
    throw error
  }
}

class Session {
  private socket: Socket
  private reader: Reader
  private extensions = new Map<string, string>()

  constructor(socket: Socket) {
    this.socket = socket
    this.reader = new Reader(socket, ANSWER_MS)
  }

  close() {
    // Said goodbye, not waited for.
    void this.socket
      .write(ascii('QUIT\r\n'))
      .catch(() => undefined)
      .finally(() => this.socket.close())
  }

  private async reply(reader = this.reader): Promise<Reply> {
    const lines: string[] = []
    for (;;) {
      const line = latin1(await reader.line(MAX_LINE))
      const match = /^(\d{3})([ -]?)(.*)$/.exec(line)
      if (!match) throw new MailServerError('protocol', line)
      lines.push(match[3])
      if (match[2] !== '-') return { code: Number(match[1]), lines }
    }
  }

  /** Sends a line and expects an answer that starts with `expect` (2: it's done). */
  private async ask(line: string, expect: number) {
    if (/[\r\n]/.test(line)) throw new MailServerError('protocol', 'Not a command')
    await this.socket.write(new TextEncoder().encode(`${line}\r\n`))
    return this.expect(expect)
  }

  private async expect(expected: number, reader = this.reader) {
    const reply = await this.reply(reader)
    if (Math.floor(reply.code / 100) === expected) return reply
    const said = reply.lines.map((line) => line.replace(/^\d\.\d+\.\d+ /, '')).join(' ')
    throw new MailServerError('said', said || String(reply.code), reply.code)
  }

  async start(secure: boolean) {
    await this.expect(2)
    await this.hello()
    if (secure) return
    if (!this.extensions.has('STARTTLS')) {
      throw new MailServerError('tls', 'The server has no secure connection')
    }
    await this.ask('STARTTLS', 2)
    if (this.reader.waiting) throw new MailServerError('tls', 'Data before the secure connection')
    await this.socket.startTls()
    this.reader = new Reader(this.socket, ANSWER_MS)
    await this.hello()
  }

  private async hello() {
    // An address that says nothing about the device.
    const { lines } = await this.ask('EHLO [127.0.0.1]', 2)
    this.extensions = new Map(
      lines.slice(1).map((line) => {
        const [name, ...rest] = line.trim().split(/[ =]/)
        return [name.toUpperCase(), rest.join(' ').toUpperCase()]
      })
    )
  }

  async signIn(login: Login) {
    const offered = new Set((this.extensions.get('AUTH') ?? '').split(' '))
    try {
      if ('accessToken' in login) {
        const { code } = await this.auth(`AUTH XOAUTH2 ${xoauth2(login.user, login.accessToken)}`)
        // It says what's wrong this way, and ends once it's answered.
        if (code === 334) await this.ask('', 2)
      } else if (offered.has('PLAIN') || !offered.has('LOGIN')) {
        await this.ask(`AUTH PLAIN ${saslPlain(login.user, login.password)}`, 2)
      } else {
        const utf8 = new TextEncoder()
        await this.ask('AUTH LOGIN', 3)
        await this.ask(base64(utf8.encode(login.user)), 3)
        await this.ask(base64(utf8.encode(login.password)), 2)
      }
    } catch (error) {
      // 4xx: not now. Anything else: not with this sign-in.
      if (error instanceof MailServerError && error.kind === 'said' && (error.status ?? 0) >= 500) {
        throw new MailServerError('auth', error.said, error.status)
      }
      throw error
    }
  }

  private async auth(line: string) {
    await this.socket.write(ascii(`${line}\r\n`))
    const reply = await this.reply()
    if (reply.code === 334 || Math.floor(reply.code / 100) === 2) return reply
    throw new MailServerError('said', reply.lines.join(' '), reply.code)
  }

  /** `last` runs right before the server could take the message, and may throw to stop that. */
  async send(envelope: Envelope, raw: Uint8Array, last?: () => void) {
    const names = [envelope.from, ...envelope.to]
    for (const address of names) {
      if (/[\s<>]/.test(address)) throw new MailServerError('said', `Not an address: ${address}`)
    }
    const international = names.some((address) => /[^\x20-\x7e]/.test(address))
    if (international && !this.extensions.has('SMTPUTF8')) {
      throw new MailServerError('said', 'It can’t send to an address with letters beyond a to z')
    }
    const most = Number(this.extensions.get('SIZE')) || 0
    if (most && raw.length > most) {
      throw new MailServerError('said', 'The message is too large for it', 552)
    }
    const options = [
      ...(this.extensions.has('SIZE') ? [`SIZE=${raw.length}`] : []),
      ...(this.extensions.has('8BITMIME') ? ['BODY=8BITMIME'] : []),
      ...(international ? ['SMTPUTF8'] : []),
    ]
    await this.ask(['MAIL FROM:', `<${envelope.from}>`, ...options.map((o) => ` ${o}`)].join(''), 2)
    for (const to of envelope.to) await this.ask(`RCPT TO:<${to}>`, 2)
    await this.ask('DATA', 3)
    const all = stuffed(raw)
    // Without its end, the server can't take it (RFC 5321, 4.1.1.4).
    await this.socket.write(all.slice(0, -END))
    last?.()
    // From here it may have, even if its answer never comes.
    try {
      await this.socket.write(all.slice(-END))
      this.reader = this.reader.waiting ? this.reader : new Reader(this.socket, ACCEPT_MS)
      await this.expect(2)
    } catch (error) {
      if (error instanceof MailServerError && error.kind !== 'said') {
        throw new SendUnknownError(error.kind, error.said)
      }
      throw error
    }
  }
}

/** The dot and line break that end a message. */
const END = 3

/** Lines that start with a dot get one more, and a lone dot ends it (RFC 5321, 4.5.2). */
export function stuffed(raw: Uint8Array) {
  const parts: Uint8Array[] = []
  const dot = ascii('.')
  let from = 0
  for (let at = 0; at < raw.length; at++) {
    if (raw[at] !== 0x2e || (at > 0 && raw[at - 1] !== 0x0a)) continue
    parts.push(raw.subarray(from, at), dot)
    from = at
  }
  parts.push(raw.subarray(from))
  const ended = raw.length >= 2 && raw[raw.length - 2] === 0x0d && raw[raw.length - 1] === 0x0a
  parts.push(ascii(ended || !raw.length ? '.\r\n' : '\r\n.\r\n'))
  return joinBytes(parts)
}
