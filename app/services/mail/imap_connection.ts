import { ImapFlow } from 'imapflow'
import logger from '@adonisjs/core/services/logger'
import type MailAccount from '#models/mail/mail_account'
import { imapTarget, mailServer } from '#services/mail/mail_connection'

export { mailServer }

/** Why a connection was lost, when there was a reason (a reset, a server that stopped answering). */
const lost = new WeakMap<ImapFlow, Error>()

/**
 * A connection to an account's IMAP server; close it with logout() when
 * done. Where it goes and how it logs in depend on the provider (mail_connection.ts).
 *
 * One that's cut off, or that says nothing for `socketTimeout`, raises an
 * 'error' event besides failing what was asked of it. Node ends the whole
 * server for such an event with nobody listening, so it's always listened for.
 */
export async function imapClient(account: MailAccount) {
  const target = await imapTarget(account)
  const client = new ImapFlow({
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
  client.on('error', (error) => {
    lost.set(client, error)
    // An account that's only being checked, or a vacation reply's, has no id.
    logger.warn({ err: error, accountId: account.id }, 'Mail server connection lost')
  })
  return client
}

/**
 * Throws if the connection was lost. ImapFlow answers some commands (a
 * search, a flag, a move) with false then, as if the server had refused, so
 * this is asked before taking what was done as done.
 */
export function assertConnected(client: ImapFlow) {
  if (client.usable) return
  const closed = Object.assign(new Error('Connection closed'), { code: 'NoConnection' })
  throw lost.get(client) ?? closed
}

/** Connects, runs `work`, and always disconnects. Fails if the connection was lost meanwhile. */
export async function withImap<T>(account: MailAccount, work: (client: ImapFlow) => Promise<T>) {
  const client = await imapClient(account)
  await client.connect()
  try {
    const result = await work(client)
    assertConnected(client)
    return result
  } finally {
    await client.logout().catch(() => client.close())
  }
}
