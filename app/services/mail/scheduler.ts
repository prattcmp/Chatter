import { DateTime } from 'luxon'
import logger from '@adonisjs/core/services/logger'
import { wakeUp } from '#shared/mail/filing'
import Message from '#models/mail/message'
import User from '#models/user'
import MailDeliveryService from '#services/mail/mail_delivery_service'
import { NoRecipientsError, NoSenderError, SendFailedError } from '#services/mail/mail_errors'
import ImapWriter from '#services/mail/imap_writer'
import PhoneMail from '#services/mail/phone_mail'
import MailSeal from '#services/mail/mail_seal'
import MailResponders from '#services/mail/mail_responders'
import MailWakes from '#services/mail/mail_wakes'

/** How often due messages are looked for (undo send waits a few seconds, so this is short). */
const EVERY_MS = 1000

/** A time as the database stores it, for comparing in a query. */
export function sqlTime(query: { client: { dialect: { dateTimeFormat: string } } }, at: DateTime) {
  return at.setZone('local').toFormat(query.client.dialect.dateTimeFormat)
}

/** A time the app sent (ISO 8601), if it's in the future (within a few years). */
export function futureTime(value: string | undefined, now = DateTime.now()) {
  if (!value) return null
  const at = DateTime.fromISO(value)
  if (!at.isValid || at <= now.minus({ seconds: 30 }) || at > now.plus({ years: 5 })) return null
  return at
}

/**
 * Messages that wait for a time, in the server's own process:
 *
 * - Scheduled (send later, and the seconds you have to undo a send): sent
 *   when their time comes. If sending fails, the message goes back to
 *   Drafts with the reason.
 * - Snoozed: back to the Inbox, unread, when their time comes.
 *
 * Both live in the database, so nothing is lost if the server stops; it
 * catches up when it starts again. `node ace mail:sync` runs them too.
 */
export default class Scheduler {
  private static timer: ReturnType<typeof setInterval> | null = null
  private static running: Promise<unknown> | null = null
  private static answering: Promise<unknown> | null = null

  static start() {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick(), EVERY_MS)
    this.timer.unref?.()
  }

  static async stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    await Promise.all([this.running, this.answering])
  }

  private static async tick() {
    // On its own: a mail server that doesn't answer mustn't keep anything else waiting.
    this.answering ??= MailResponders.run()
      .catch((error) => logger.warn({ err: error }, 'Vacation replies failed'))
      .finally(() => (this.answering = null))
    if (this.running) return
    this.running = this.runDue()
      .catch((error) => logger.warn({ err: error }, 'Scheduled work failed'))
      .finally(() => (this.running = null))
  }

  /** Sends and wakes everything that's due by `now`. */
  static async runDue(now = DateTime.now()) {
    await this.recoverStuck(now)
    const sent = await this.sendDue(now)
    await MailWakes.run(now)
    const woken = await this.wakeDue(now)
    return { sent, woken }
  }

  private static async sendDue(now: DateTime) {
    const query = Message.query()
    const due = await query
      .where('folder', 'scheduled')
      .whereNotNull('sendAt')
      .where('sendAt', '<=', sqlTime(query, now))
      .orderBy('sendAt', 'asc')
      .limit(20)
    let sent = 0
    for (const message of due) {
      // Taken: cleared send_at means it's sending, so it can't be undone any more.
      const claim = Message.query()
      const claimed = await claim
        .where('id', message.id)
        .where('folder', 'scheduled')
        .whereNotNull('sendAt')
        .update({ sendAt: null, updatedAt: sqlTime(claim, DateTime.now()) })
      if (!Number(Array.isArray(claimed) ? claimed[0] : claimed)) continue
      message.sendAt = null
      const user = await User.find(message.userId)
      if (!user) continue
      try {
        await MailSeal.openHeld(message)
        await MailDeliveryService.send(user, message)
        sent++
        // The keys kept with it open nothing from here on.
        await MailSeal.reseal(message)
        await message.save()
      } catch (error) {
        const reason =
          error instanceof SendFailedError ||
          error instanceof NoRecipientsError ||
          error instanceof NoSenderError
            ? error.message
            : "Chatter couldn't send it. Open it and try again."
        logger.warn({ err: error, messageId: message.id }, 'Scheduled send failed')
        // It went, and only filing it after that didn't work.
        if (message.folder === 'sent') continue
        message.merge({ folder: 'drafts', sendError: reason.slice(0, 500) })
        await MailSeal.reseal(message)
        await message.save()
      }
    }
    return sent
  }

  /** Started sending but never finished (the server stopped mid-send): back to Drafts, saying so. */
  private static async recoverStuck(now: DateTime) {
    const query = Message.query()
    await query
      .where('folder', 'scheduled')
      .whereNull('sendAt')
      .where('updatedAt', '<', sqlTime(query, now.minus({ minutes: 10 })))
      .update({
        folder: 'drafts',
        releasedKeys: null,
        sendError: 'Chatter stopped while sending this, so it may not have gone. Check Sent.',
        updatedAt: sqlTime(query, now),
      })
  }

  private static async wakeDue(now: DateTime) {
    const query = Message.query()
    const due = await query
      .where('folder', 'snoozed')
      .whereNotNull('snoozedUntil')
      .where('snoozedUntil', '<=', sqlTime(query, now))
      .limit(200)
    for (const message of due) await wake(message)
    for (const userId of new Set(due.map((message) => message.userId))) {
      await PhoneMail.arrived(userId)
    }
    return due.length
  }
}

/** Back to the Inbox, unread (and on its IMAP server, if it was snoozed from another folder). */
export async function wake(message: Message) {
  wakeUp(message)
  await message.save()
  ImapWriter.queueSync(message, { moved: true })
}
