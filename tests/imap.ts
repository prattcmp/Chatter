import type { AddressInfo } from 'node:net'
// @ts-expect-error: no types for this test server
import hoodiecrow from 'hoodiecrow-imap'
import { testCertificate } from '#tests/device_host'

/**
 * A real IMAP server on a random local port (Hoodiecrow, made for testing
 * IMAP clients), with an INBOX holding `messages`. Signs in as
 * testuser / testpass. Nothing touches the network beyond this machine.
 */
type Seed = { raw: string; flags?: string[] }

export async function startImapServer(
  messages: Seed[],
  folders: Record<string, { specialUse?: string; messages?: Seed[] }> = {},
  /** Can be made secure (STARTTLS), with a certificate for localhost: devices insist. */
  options: { tls?: boolean; secure?: boolean; certificate?: { key: Buffer; cert: Buffer } } = {}
) {
  const server = hoodiecrow({
    plugins: [
      'IDLE',
      'SPECIAL-USE',
      'MOVE',
      'UIDPLUS',
      ...(options.tls && !options.secure ? ['STARTTLS'] : []),
    ],
    ...(options.tls ? { credentials: options.certificate ?? testCertificate } : {}),
    // Encrypted from the first byte.
    secureConnection: Boolean(options.secure),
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
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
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
