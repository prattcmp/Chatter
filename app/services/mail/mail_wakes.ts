import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import { storedTime } from '#services/database'
import PushService from '#services/push_service'

/** How long a phone that was woken quietly has to send it, before its owner is told. */
const QUIET_MINUTES = 3
/** Whoever hasn't sent it by then won't because of this. */
const FORGET_DAYS = 7
/** One person's scheduled messages. */
export const MOST_WAKES = 500

/**
 * Scheduled mail from a Private mailbox. The message waits in its owner's
 * vault, and one of their devices sends it: this server has nothing of it but
 * a random id and a time (shared/mail/private/outbox.ts). At that time it wakes
 * their phones, and tells them if nothing came of that.
 *
 * Whichever device sends the message clears the id (`wake/clear`), and so does
 * one that calls it back. Being woken for nothing does no harm.
 */
export default class MailWakes {
  /** False: they have too many. */
  static async set(userId: number, id: string, at: DateTime) {
    const query = () => db.from('mail_wakes').where('user_id', userId)
    const dueAt = storedTime(at)
    const changed = await query().where('id', id).update({ due_at: dueAt, told: 0 })
    if (Number(changed)) return true
    const [{ n }] = await query().count('* as n')
    if (Number(n) >= MOST_WAKES) return false
    // Someone else's id can't be taken over: it's the table's key.
    await db.table('mail_wakes').insert({ id, user_id: userId, due_at: dueAt, told: 0 })
    return true
  }

  /** By whoever knows the id. */
  static async clear(ids: string[]) {
    await db.from('mail_wakes').whereIn('id', ids).delete()
  }

  static async run(now = DateTime.now()) {
    const due = async (told: number, at: DateTime) => {
      const rows: { id: string; user_id: number }[] = await db
        .from('mail_wakes')
        .where('told', told)
        .where('due_at', '<=', storedTime(at))
        .orderBy('due_at')
        .limit(500)
      if (!rows.length) return []
      const ids = rows.map(({ id }) => id)
      await db
        .from('mail_wakes')
        .whereIn('id', ids)
        .update({ told: told + 1 })
      return [...new Set(rows.map((row) => Number(row.user_id)))]
    }
    for (const user of await due(0, now)) await PushService.wakeForMail(user)
    const quiet = now.minus({ minutes: QUIET_MINUTES })
    for (const user of await due(1, quiet)) await PushService.readyToSend(user)
    await db
      .from('mail_wakes')
      .where('told', 2)
      .where('due_at', '<=', storedTime(now.minus({ days: FORGET_DAYS })))
      .delete()
  }
}
