import { ImapFlow } from 'imapflow'
import type MailAccount from '#models/mail/mail_account'
import { imapTarget, mailServer } from '#services/mail/mail_connection'

export { mailServer }

/**
 * A connection to an account's IMAP server; close it with logout() when
 * done. Where it goes and how it logs in depend on the provider (mail_connection.ts).
 */
export async function imapClient(account: MailAccount) {
  const target = await imapTarget(account)
  return new ImapFlow({
    host: target.host,
    servername: target.servername,
    port: target.port,
    secure: target.secure,
    ...(target.certificate ? { doSTARTTLS: true, tls: { ca: target.certificate } } : {}),
    auth: target.auth ?? undefined,
    logger: false,
    // Yahoo shows only a folder's newest messages (1,000 or so) unless they're
    // asked for by UID alone, as everything here does.
    uidOnly: account.isYahoo ? 'auto' : false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  })
}

/** Connects, runs `work`, and always disconnects. */
export async function withImap<T>(account: MailAccount, work: (client: ImapFlow) => Promise<T>) {
  const client = await imapClient(account)
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.logout().catch(() => client.close())
  }
}
