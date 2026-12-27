/**
 * The website's way to a mail server. A browser can't open a connection to
 * one, so the Chatter server opens it and passes bytes along
 * (app/controllers/mail/tunnel_controller.ts), over plain HTTP: one request
 * brings what the mail server says, others take what the page says. What
 * goes through is encrypted from the page to the mail server (tls_host.ts).
 */
import { MailServerError, joinBytes } from '../device/host.js'

/** Where the tunnel goes: IMAP and SMTP as mail apps use them, always encrypted. */
export const TUNNEL_PORTS: readonly number[] = [993, 465, 587]

/** Bytes to and from a mail server, as they are. */
export interface Pipe {
  /** Goes after everything sent before it. */
  send(bytes: Uint8Array): void
  /** Once everything sent has been passed on. Rejects if it couldn't be. */
  flushed(): Promise<void>
  /** Who hears what comes, and that nothing more will. What came before is told at once. */
  listen(heard: (bytes: Uint8Array) => void, ended: () => void): void
  close(): void
}

export type OpenPipe = (host: string, port: number, timeoutMs: number) => Promise<Pipe>

/** Holds what comes until someone listens. */
export class Inlet {
  private early: Uint8Array[] = []
  private over = false
  private heard: ((bytes: Uint8Array) => void) | null = null
  private ended: (() => void) | null = null

  push(bytes: Uint8Array) {
    if (this.heard) this.heard(bytes)
    else this.early.push(bytes)
  }

  end() {
    if (this.over) return
    this.over = true
    this.ended?.()
  }

  listen(heard: (bytes: Uint8Array) => void, ended: () => void) {
    this.heard = heard
    this.ended = ended
    for (const bytes of this.early.splice(0)) heard(bytes)
    if (this.over) ended()
  }
}

/** Sent in one request at most. */
export const MOST_AT_ONCE = 512 * 1024

class HttpPipe implements Pipe {
  private inlet = new Inlet()
  private waiting: Uint8Array[] = []
  private going: Promise<void> | null = null
  private failed = false
  /** The mail server hung up, or the way there broke. */
  private over = false
  private stop = new AbortController()

  private url: string
  private headers: Record<string, string>

  constructor(url: string, headers: Record<string, string>) {
    this.url = url
    this.headers = headers
    void this.hear()
  }

  private ask(method: string, body?: Uint8Array) {
    return fetch(this.url, {
      method,
      headers: {
        ...this.headers,
        ...(body && { 'Content-Type': 'application/octet-stream' }),
      },
      ...(body && { body: body as Uint8Array<ArrayBuffer> }),
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      signal: method === 'DELETE' ? null : this.stop.signal,
    })
  }

  private async hear() {
    try {
      const reply = await this.ask('GET')
      if (!reply.ok || !reply.body) throw new MailServerError('closed')
      const reader = reply.body.getReader()
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        this.inlet.push(value)
      }
    } catch {
      this.failed = true
    }
    this.over = true
    this.inlet.end()
  }

  /** One request at a time, so nothing overtakes anything. */
  private async pump() {
    while (this.waiting.length) {
      const parts: Uint8Array[] = []
      let size = 0
      while (this.waiting.length && (!size || size + this.waiting[0].length <= MOST_AT_ONCE)) {
        const part = this.waiting.shift()!
        parts.push(part)
        size += part.length
      }
      const reply = await this.ask('POST', joinBytes(parts))
      if (!reply.ok) throw new MailServerError('closed')
    }
  }

  send(bytes: Uint8Array) {
    if (this.failed) return
    // A copy: the caller may use its memory for something else.
    for (let at = 0; at < bytes.length; at += MOST_AT_ONCE) {
      this.waiting.push(bytes.slice(at, at + MOST_AT_ONCE))
    }
    this.going ??= this.pump()
      .catch(() => {
        // Never the rest after a part that may not have arrived.
        this.failed = true
        this.waiting = []
      })
      .finally(() => (this.going = null))
  }

  async flushed() {
    while (this.going) await this.going
    if (this.failed) throw new MailServerError('closed')
  }

  listen(heard: (bytes: Uint8Array) => void, ended: () => void) {
    this.inlet.listen(heard, ended)
  }

  close() {
    if (this.stop.signal.aborted) return
    // What was said last (a goodbye) still goes, if it goes soon.
    const soon = new Promise<void>((resolve) => setTimeout(resolve, 2000))
    void Promise.race([this.flushed(), soon])
      .catch(() => undefined)
      .then(() => {
        this.stop.abort()
        return this.over ? undefined : this.ask('DELETE')
      })
      .catch(() => undefined)
  }
}

/** Through the Chatter server at `origin`, as whoever is signed in there. `headers`: the page's (lib/http.ts). */
export function httpPipes(origin: string, headers: Record<string, string>): OpenPipe {
  return async (host, port, timeoutMs) => {
    const url = `${origin}/api/mail/tunnel`
    let reply: Response
    try {
      reply = await fetch(url, {
        method: 'POST',
        headers: {
          ...headers,
          'Accept': 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ host, port }),
        credentials: 'same-origin',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs + 5000),
      })
    } catch {
      throw new MailServerError('timeout')
    }
    const answer = (await reply.json().catch(() => null)) as {
      id?: string
      problem?: 'address' | 'refused' | 'timeout'
      error?: string
    } | null
    if (answer?.problem) throw new MailServerError(answer.problem)
    if (!reply.ok || !answer?.id) {
      throw new Error(answer?.error ?? 'Chatter didn’t answer. Try again in a moment.')
    }
    return new HttpPipe(`${url}/${answer.id}`, headers)
  }
}
