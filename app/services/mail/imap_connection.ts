import { ImapFlow } from 'imapflow'
import config from '@adonisjs/core/services/config'
import type MailAccount from '#models/mail/mail_account'
import { resolvePublicHost } from '#services/public_net'

/** Where to connect for a mail server, once it's known to be allowed (config/email.ts). */
export function mailServer(host: string) {
  return resolvePublicHost(host, config.get<boolean>('email.privateServers', false))
}

/** A connection to an account's IMAP server; close it with logout() when done. */
export async function imapClient(account: MailAccount) {
  const { address, servername } = await mailServer(account.imapHost!)
  return new ImapFlow({
    host: address,
    servername,
    port: account.imapPort ?? (account.imapSecure ? 993 : 143),
    secure: account.imapSecure,
    auth: { user: account.imapUsername!, pass: account.imapPassword! },
    logger: false,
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
