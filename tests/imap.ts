import type { AddressInfo, Socket } from 'node:net'
import { setTimeout } from 'node:timers/promises'
// @ts-expect-error: no types for this test server
import hoodiecrow from 'hoodiecrow-imap'
import { drainBackground } from '#services/mail/background'
import { testCertificate } from '#tests/device_host'

/**
 * A real IMAP server on a random local port (Hoodiecrow, made for testing
 * IMAP clients), with an INBOX holding `messages`. Signs in as
 * testuser / testpass. Nothing touches the network beyond this machine.
 */
type Seed = { raw: string; flags?: string[] }

/** What an account of it needs. */
export const imapAccount = (port: number) => ({
  emailAddress: 'ada@example.com',
  imapHost: '127.0.0.1',
  imapPort: port,
  imapSecure: false,
  imapUsername: 'testuser',
  imapPassword: 'testpass',
})

export async function startImapServer(
  messages: Seed[],
  folders: Record<string, { specialUse?: string; messages?: Seed[] }> = {},
  /** Can be made secure (STARTTLS), with a certificate for localhost: devices insist. The rest is the server's own. */
  {
    tls,
    secure,
    certificate,
    ...options
  }: {
    tls?: boolean
    secure?: boolean
    certificate?: { key: Buffer; cert: Buffer }
    [option: string]: unknown
  } = {}
) {
  const server = hoodiecrow({
    plugins: ['IDLE', 'SPECIAL-USE', 'MOVE', 'UIDPLUS', ...(tls && !secure ? ['STARTTLS'] : [])],
    ...(tls ? { credentials: certificate ?? testCertificate } : {}),
    // Encrypted from the first byte.
    secureConnection: Boolean(secure),
    ...options,
    storage: {
      'INBOX': { messages },
      '': {
        folders: Object.fromEntries(
          Object.entries(folders).map(([name, folder]) => [
            name,
            {
              ...(folder.specialUse ? { 'special-use': folder.specialUse } : {}),
              messages: folder.messages ?? [],
            },
          ])
        ),
      },
    },
  })
  // Hoodiecrow writes a reply line by line. Without this, each command waits
  // about 40 ms for the client's delayed ACK before the rest goes out.
  let cut: { at: RegExp; how: 'reset' | 'close' | 'stall' } | null = null
  let held: { at: RegExp; reached: () => void; letThrough: Promise<void> } | null = null
  server.server.prependListener('connection', (socket: Socket) => {
    socket.setNoDelay(true)
    const emit = socket.emit.bind(socket)
    let stalled = false
    socket.emit = (event: string | symbol, ...args: any[]) => {
      if (event !== 'data') return emit(event, ...args)
      if (stalled) return true
      if (held?.at.test(String(args[0]))) {
        held.reached()
        void held.letThrough.then(() => emit(event, ...args))
        held = null
        return true
      }
      if (!cut?.at.test(String(args[0]))) return emit(event, ...args)
      if (cut.how === 'reset') socket.resetAndDestroy()
      else if (cut.how === 'close') socket.end()
      stalled = true
      cut = null
      return true
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo

  return {
    port,
    /** New mail arriving at the outside mailbox. */
    deliver: (raw: string, path = 'INBOX') => server.appendMessage(path, [], new Date(), raw),
    /** What the server holds in a folder: each message's subject line and flags. */
    contents: (path: string) =>
      ((server.getMailbox(path)?.messages ?? []) as any[]).map((m) => ({
        subject: /^Subject: (.*)$/m.exec(String(m.raw))?.[1] ?? '',
        flags: [...(m.flags ?? [])] as string[],
        uid: m.uid as number,
      })),
    /** Another mail app deletes a message (by subject). */
    remove: (path: string, subject: string) => {
      const mailbox = server.getMailbox(path)
      mailbox.messages = mailbox.messages.filter(
        (m: any) => !String(m.raw).includes(`Subject: ${subject}`)
      )
    },
    /**
     * Drops the next connection that sends a command like `at`, before
     * answering it: cut off, closed properly, or never answered again.
     */
    drop(at: RegExp, how: 'reset' | 'close' | 'stall') {
      cut = { at, how }
    },
    /** Holds the next command like `at`: `reached` once it's here, until `letThrough`. */
    hold(at: RegExp) {
      const reached = Promise.withResolvers<void>()
      const letThrough = Promise.withResolvers<void>()
      held = { at, reached: reached.resolve, letThrough: letThrough.promise }
      return { reached: reached.promise, letThrough: letThrough.resolve }
    },
    /**
     * Closing cuts off whoever is still connected, which would fail the app's
     * work. So that finishes first, and connections that are ending get a
     * moment to.
     */
    async close() {
      await drainBackground()
      for (let i = 0; i < 10 && server.connections.size; i++) await setTimeout(5)
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

/**
 * As Yahoo's IMAP server is set up: app password or OAuth token (OAUTHBEARER),
 * UID-only sessions, and at most `messageLimit` messages to a command (1000
 * there). Without UID-only, a client gets only the newest that many.
 */
export function startYahooServer(
  messages: Seed[],
  { messageLimit = 1000, sent = [] as Seed[], tls = false } = {}
) {
  return startImapServer(
    messages,
    {
      Sent: { specialUse: '\\Sent', messages: sent },
      Bulk: { specialUse: '\\Junk' },
      Trash: { specialUse: '\\Trash' },
      Archive: { specialUse: '\\Archive' },
    },
    {
      plugins: [
        'AUTH-PLAIN',
        'OAUTHBEARER',
        'SASL-IR',
        'IDLE',
        'SPECIAL-USE',
        'MOVE',
        'UIDPLUS',
        'ENABLE',
        'UIDONLY',
        'PARTIAL',
        'MESSAGELIMIT',
        ...(tls ? ['STARTTLS'] : []),
      ],
      tls,
      messageLimit,
      users: {
        'ada@yahoo.com': {
          password: 'abcdefghijklmnop',
          xoauth2: { accessToken: 'access-1', sessionTimeout: 3_600_000 },
        },
      },
    }
  )
}

export function rawMessage(n: number) {
  return [
    `From: Sender ${n} <sender${n}@example.org>`,
    'To: ada@example.com',
    `Subject: Outside message ${n}`,
    `Message-ID: <outside-${n}@example.org>`,
    'Date: Tue, 01 Dec 2026 10:00:00 +0000',
    '',
    `Body ${n}`,
  ].join('\r\n')
}

/** The first `count` of those, for a server to start with. */
export const rawMessages = (count: number) =>
  Array.from({ length: count }, (_, n) => ({ raw: rawMessage(n + 1) }))
