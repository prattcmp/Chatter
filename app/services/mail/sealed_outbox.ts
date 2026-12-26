import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import Message from '#models/mail/message'
import { sqlTime } from '#services/database'
import PushService from '#services/push_service'

/** A device that claimed a message says how it went well before this; after it, nobody knows. */
const SILENT_MINUTES = 10
/** How long an open app has to send a message that's due, before phones say it's waiting. */
const NOTIFY_AFTER_MINUTES = 2

type Claimed = 'yes' | 'taken' | 'early'

/** A message's sealed parts, and what it's told apart by, as columns. */
export type SealedColumns = {
  seal_key: string
  seal_salt: string
  sealed_head: string
  sealed_text: string
  sealed_body: string
  message_id: string | null
  thread_key: string | null
}

/** Devices take in what changed since they last looked. */
const now = () => ({ updated_at: sqlTime(DateTime.now()) })

/**
 * Mail that its owner's own devices send, now or later: this server knows
 * when, and which message, but can't read it. Every device that's open knows
 * the same, and any may send it; this makes sure that exactly one does.
 *
 * - Once a device is signed in at the mail server, and before it says anything
 *   of a message there, it has to claim it. One row changes hands in one
 *   UPDATE, so of two devices one gets it.
 * - A claim is for one attempt and never passes to another by itself, not even
 *   when the device goes silent. Only a device that knows that the message
 *   didn't go gives it back: to wait for another try, or to Drafts with what
 *   the mail server said.
 * - If nobody can tell (the answer from the mail server was lost, or the
 *   device died), it's 'unsure'. Its Message-ID was fixed before the first
 *   attempt, so a copy turning up in the mailbox's Sent folder settles it
 *   (CourierService.store). Otherwise its owner is asked, and nothing more
 *   goes out until they've said.
 * - Cancelling is an UPDATE on the same row that only works before a claim.
 *
 * A device also stops an attempt that has taken too long (SEND_WITHIN_MS in
 * shared/mail/courier.ts, less than SILENT_MINUTES): one that slept in between
 * can't wake up and send what its owner has since sent again.
 */
export default class SealedOutbox {
  private static async one(query: Promise<unknown>) {
    const changed = await query
    return Number(Array.isArray(changed) ? changed[0] : changed) === 1
  }

  private static row(userId: number, id: number) {
    return db.from('mail_messages').where('id', id).where('user_id', userId)
  }

  private static waiting(userId: number, id: number) {
    return this.row(userId, id).where('folder', 'scheduled').where('send_by', 'devices')
  }

  /** A draft waits to go, as it is in `sealed`: in one step, so nothing older of it can go. */
  static schedule(userId: number, id: number, at: DateTime, sealed: SealedColumns) {
    return this.one(
      this.row(userId, id)
        .where('folder', 'drafts')
        .update({
          folder: 'scheduled',
          send_by: 'devices',
          send_at: sqlTime(at),
          send_error: null,
          send_claim: null,
          send_claimed_at: null,
          send_unsure_at: null,
          send_notified_at: null,
          ...sealed,
          ...now(),
        })
    )
  }

  /**
   * One attempt at sending. `salt`: of the sealed message the device has, so
   * it can't send what was there before a change.
   */
  static async claim(
    userId: number,
    id: number,
    claim: string,
    salt: string,
    at = DateTime.now()
  ): Promise<Claimed> {
    const got = await this.one(
      this.waiting(userId, id)
        .whereNull('send_claim')
        .where('seal_salt', salt)
        .where('send_at', '<=', sqlTime(at))
        .update({ send_claim: claim, send_claimed_at: sqlTime(at) })
    )
    if (got) return 'yes'
    const row = await this.waiting(userId, id)
      .select('send_claim', 'send_unsure_at', 'seal_salt')
      .first()
    // The same attempt asking again: the first answer didn't reach it.
    if (row?.send_claim === claim && !row.send_unsure_at) return 'yes'
    return row && !row.send_claim && row.seal_salt === salt ? 'early' : 'taken'
  }

  /**
   * It certainly didn't go, even if nobody could tell until now: a draft again
   * with `error`, or without one, waiting for the next try.
   */
  static release(userId: number, id: number, claim: string, error: string | null) {
    const back =
      error === null
        ? { send_claim: null, send_claimed_at: null, send_unsure_at: null }
        : { ...BACK, send_error: error.slice(0, 500) }
    return this.one(
      this.waiting(userId, id)
        .where('send_claim', claim)
        .update({ ...back, ...now() })
    )
  }

  /** The device can't tell whether it went. */
  static unsure(userId: number, id: number, claim: string) {
    return this.one(
      this.waiting(userId, id)
        .where('send_claim', claim)
        .whereNull('send_unsure_at')
        .update({ send_unsure_at: sqlTime(DateTime.now()), ...now() })
    )
  }

  /**
   * It went: says the attempt that sent it, or, without a claim, its owner,
   * once nobody could tell. Where its copy on the mail server is comes with
   * the next sync (CourierService.store).
   */
  static async sent(
    userId: number,
    id: number,
    claim: string | null,
    date?: DateTime,
    messageId?: string
  ) {
    const row = await this.row(userId, id).select('send_at', 'send_claimed_at').first()
    const query = this.waiting(userId, id)
    if (claim) query.where('send_claim', claim)
    else query.whereNotNull('send_unsure_at')
    return this.one(
      query.update({
        ...BACK,
        folder: 'sent',
        send_error: null,
        // As its copy in the mailbox's Sent folder has it, so the two are known to be one.
        ...(messageId && { message_id: messageId }),
        date: date ? sqlTime(date) : (row?.send_claimed_at ?? sqlTime(DateTime.now())),
        // Kept if it went late, to say so.
        ...(date && wentLate(row?.send_at, date) && { send_at: row.send_at }),
        ...now(),
      })
    )
  }

  /**
   * A copy of it came in from the mailbox's own Sent folder, so it went,
   * whatever was known until then. False: nothing here was waiting for that.
   */
  static turnedUp(
    userId: number,
    messageId: string,
    at: { date: DateTime; path: string; uid: number }
  ) {
    return this.one(
      db
        .from('mail_messages')
        .where('user_id', userId)
        .where('message_id', messageId)
        .where('source', 'composed')
        .whereIn('folder', ['scheduled', 'drafts'])
        .update({
          ...BACK,
          folder: 'sent',
          send_error: null,
          date: sqlTime(at.date),
          imap_path: at.path,
          imap_uid: at.uid,
          ...now(),
        })
    )
  }

  /** Its owner says that it didn't go, and wants it back. */
  static again(userId: number, id: number) {
    return this.one(
      this.waiting(userId, id)
        .whereNotNull('send_unsure_at')
        .update({ ...BACK, ...now(), send_error: null })
    )
  }

  /** Whether anything waits to go from a mailbox, whoever sends it. */
  static async holds(accountId: number) {
    const waiting = await db
      .from('mail_messages')
      .where('mail_account_id', accountId)
      .where('folder', 'scheduled')
      .select('id')
      .first()
    return Boolean(waiting)
  }

  /** What waits to be sent by someone's devices, soonest first. `in`: milliseconds until it's due. */
  static async list(userId: number, at = DateTime.now()) {
    const messages = await Message.query()
      .where('userId', userId)
      .where('folder', 'scheduled')
      .where('sendBy', 'devices')
      .orderBy('sendAt')
      .limit(200)
    return messages.map((message) => ({
      id: message.id,
      /** Changes with what it says: a device that has it by this salt has it as it is. */
      salt: message.sealSalt,
      account: message.mailAccountId,
      in: message.sendAt ? message.sendAt.toMillis() - at.toMillis() : 0,
      state: message.sendUnsureAt ? 'unsure' : message.sendClaim ? 'sending' : 'waiting',
    }))
  }

  /** From the scheduler, every second: attempts gone silent, and mail no device has sent. */
  static async watch(at = DateTime.now()) {
    const scheduled = () =>
      db.from('mail_messages').where('folder', 'scheduled').where('send_by', 'devices')
    await scheduled()
      .whereNotNull('send_claim')
      .whereNull('send_unsure_at')
      .where('send_claimed_at', '<', sqlTime(at.minus({ minutes: SILENT_MINUTES })))
      .update({ send_unsure_at: sqlTime(at), ...now() })

    const due = await scheduled()
      .whereNull('send_claim')
      .whereNull('send_notified_at')
      .where('send_at', '<=', sqlTime(at))
      .select('id', 'user_id', 'send_at')
      .limit(200)
    // First the phones are woken, unseen, to send it themselves. Then they say so.
    const late = due.filter(
      (row) => toTime(row.send_at) <= at.minus({ minutes: NOTIFY_AFTER_MINUTES })
    )
    const people = (rows: typeof due) => new Set(rows.map((row) => Number(row.user_id)))
    for (const userId of people(due.filter((row) => !this.woken.has(row.id)))) {
      await PushService.wakeForMail(userId)
    }
    this.woken = new Set(due.map((row) => row.id))
    if (!late.length) return
    const ids = late.map((row) => row.id)
    await db
      .from('mail_messages')
      .whereIn('id', ids)
      .update({ send_notified_at: sqlTime(at) })
    for (const userId of people(late)) await PushService.readyToSend(userId)
  }

  /** What phones were woken for. After a restart they may be once more. */
  private static woken = new Set<number>()
}

/** As the database gives it: a Date, or text. */
const toTime = (value: Date | string) =>
  value instanceof Date ? DateTime.fromJSDate(value) : DateTime.fromSQL(value)

const LATE_MINUTES = 5
const wentLate = (due: Date | string | null | undefined, at: DateTime) =>
  Boolean(due) && toTime(due!).plus({ minutes: LATE_MINUTES }) < at

const BACK = {
  folder: 'drafts',
  send_at: null,
  send_by: null,
  send_claim: null,
  send_claimed_at: null,
  send_unsure_at: null,
  send_notified_at: null,
}
