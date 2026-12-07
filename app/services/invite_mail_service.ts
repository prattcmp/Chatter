import { createHmac } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import { sqlTime, transact } from '#services/database'
import mail from '@adonisjs/mail/services/main'
import env from '#start/env'
import ChatInviteNotification from '#mails/chat_invite_notification'

/**
 * "<Name> is trying to chat with you" invites to addresses without an
 * account. Phone numbers get none: people there see the message once they
 * join and add their number. However many people
 * write to an address, it gets at most one per hour, three per day and
 * five per week, and none after it opts out.
 *
 * Addresses are stored only as an HMAC (keyed with APP_KEY). That key is
 * also the opt-out token in the invite's link: it can't be computed without
 * APP_KEY, so only the recipient has it, and the URL doesn't carry the
 * address.
 */
export const INVITE_LIMITS = [
  { within: { hours: 1 }, max: 1 },
  { within: { days: 1 }, max: 3 },
  { within: { weeks: 1 }, max: 5 },
] as const

export type InviteOutcome = 'sent' | 'opted_out' | 'limited'

export default class InviteMailService {
  static emailKey(email: string) {
    return createHmac('sha256', env.get('APP_KEY').release())
      .update(`chatter/invite-email\n${email.trim().toLowerCase()}`)
      .digest('hex')
  }

  /** Whether `key` looks like an email key (64 hex characters). */
  static isKey(key: unknown): key is string {
    return typeof key === 'string' && /^[0-9a-f]{64}$/.test(key)
  }

  /** The page that silences these emails (the link in the email). */
  static stopUrl(email: string) {
    return new URL(`/invites/stop/${this.emailKey(email)}`, env.get('APP_URL')).toString()
  }

  /** Where mail apps post their own one-click unsubscribe (RFC 8058). */
  static oneClickUrl(email: string) {
    return `${this.stopUrl(email)}/one-click`
  }

  /**
   * Queues an invite to `email` from `senderName`, if the address's limits
   * allow and it hasn't opted out. Counting and recording happen in one
   * transaction that runs as if alone, so two
   * messages at once can't both get through.
   */
  static async send(email: string, senderName: string, at: DateTime = DateTime.now()) {
    const key = this.emailKey(email)
    // UTC: SQLite compares these as text, so every row needs the same offset.
    const now = at.toUTC()
    const outcome = await transact(async (trx): Promise<InviteOutcome> => {
      if (await trx.from('invite_opt_outs').where('email_key', key).first()) return 'opted_out'

      for (const limit of INVITE_LIMITS) {
        const since = sqlTime(now.minus(limit.within))
        const [{ total }] = await trx
          .from('invite_emails')
          .where('email_key', key)
          .where('sent_at', '>', since)
          .count('* as total')
        if (Number(total) >= limit.max) return 'limited'
      }

      const oldest = sqlTime(now.minus(INVITE_LIMITS.at(-1)!.within))
      await trx
        .from('invite_emails')
        .where('email_key', key)
        .where('sent_at', '<=', oldest)
        .delete()
      await trx.table('invite_emails').insert({ email_key: key, sent_at: sqlTime(now) })
      return 'sent'
    })

    if (outcome === 'sent') {
      const signupUrl = new URL('/login', env.get('APP_URL'))
      signupUrl.searchParams.set('email', email)
      await mail.sendLater(
        new ChatInviteNotification(email, senderName, signupUrl.toString(), {
          stopUrl: this.stopUrl(email),
          oneClickUrl: this.oneClickUrl(email),
        })
      )
    }
    return outcome
  }

  static async isStopped(key: string) {
    return Boolean(await db.from('invite_opt_outs').where('email_key', key).first())
  }

  /** Silences invite emails for the address behind `key`. Idempotent. */
  static async stop(key: string) {
    await db
      .table('invite_opt_outs')
      .insert({ email_key: key, created_at: sqlTime(DateTime.utc()) })
      .onConflict('email_key')
      .ignore()
  }

  /** Turns them back on (from the confirmation page, after a mistaken click). */
  static async resume(key: string) {
    await db.from('invite_opt_outs').where('email_key', key).delete()
  }
}
