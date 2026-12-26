import config from '@adonisjs/core/services/config'
import db from '@adonisjs/lucid/services/db'
import LocalMailMode from '#services/local_mail_mode'

/** Shown on an account whose new mail is waiting because its owner's synced mail is full. */
export function quotaFullError(limit: number) {
  const gb = Math.round((limit / 1_000_000_000) * 10) / 10
  return `Chatter keeps up to ${gb} GB of synced mail and yours is full. New mail waits on your mail server until you delete some here.`
}

/**
 * Caps the mail one person syncs through this server
 * (`chatter.storage.mailSyncMaxBytes`, 5 GB), across all their accounts.
 * What counts is each message's size on its mail server (Message.rawSize),
 * so a message's size can be checked against what's left before it's
 * downloaded. Mail written here doesn't count.
 *
 * The desktop app's local engine has no cap: that mail stays on the computer.
 */
export default class MailQuota {
  static get limit() {
    if (LocalMailMode.enabled) return Number.POSITIVE_INFINITY
    return config.get<number>('chatter.storage.mailSyncMaxBytes')
  }

  /** Bytes of synced mail a user keeps here. */
  static async used(userId: number) {
    const row = await db
      .from('mail_messages')
      .where('user_id', userId)
      .sum('raw_size as total')
      .first()
    return Number(row?.total ?? 0)
  }

  /** What one sync may still bring in for a user. */
  static async budget(userId: number): Promise<SyncBudget> {
    const limit = this.limit
    if (limit === Number.POSITIVE_INFINITY) return { left: limit, full: false, limit }
    return { left: Math.max(0, limit - (await this.used(userId))), full: false, limit }
  }
}

/** What's left for one sync; `full` once a message didn't fit. */
export type SyncBudget = { left: number; full: boolean; limit: number }
