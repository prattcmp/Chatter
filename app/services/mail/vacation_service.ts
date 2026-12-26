import { DateTime } from 'luxon'
import MailComposer from 'nodemailer/lib/mail-composer'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import { formatAddress, type Address } from '#shared/mail/addresses'
import Message from '#models/mail/message'
import User from '#models/user'
import MailSettings from '#models/mail/mail_settings'
import MailAccount from '#models/mail/mail_account'
import MailDeliveryService from '#services/mail/mail_delivery_service'
import { runInBackground } from '#services/mail/background'
import ContactsService from '#services/mail/contacts_service'
import MailSeal from '#services/mail/mail_seal'

/** Each sender gets the auto-reply at most once in this many days (RFC 3834 suggests a few). */
export const VACATION_REPEAT_DAYS = 4

/** Mail older than this isn't answered (an account's first sync brings in old mail). */
const ANSWER_WITHIN_DAYS = 2

/** What the incoming message's headers say about whether to answer it. */
export type IncomingHeaders = {
  autoSubmitted: string | null
  precedence: string | null
  listId: string | null
}

const NO_REPLY =
  /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|notifications?)([+.-]|@)/i

/**
 * The vacation auto-reply (Settings → Vacation reply), as Gmail, Outlook and
 * Fastmail have it: while it's on, new mail in your Inbox from a person
 * gets your message back, once every few days per sender, from the account
 * it came to. Mail from lists, robots and other auto-replies isn't answered
 * (RFC 3834), nor mail you were only Bcc'd on, nor mail that rules moved
 * out of the Inbox.
 */
export default class VacationService {
  static queue(message: Message, headers: IncomingHeaders) {
    const id = message.id
    runInBackground(`vacation reply for message ${id}`, async () => {
      const fresh = await Message.find(id)
      // Its text is only here, in memory, if it's kept encrypted.
      if (fresh && (await MailSeal.carry(message, fresh))) await this.consider(fresh, headers)
    })
  }

  static async consider(of: Message | number, headers: IncomingHeaders, now = DateTime.now()) {
    const message = typeof of === 'number' ? await Message.find(of) : of
    if (!message || message.folder !== 'inbox' || message.isMuted) return false
    const settings = await MailSettings.for(message.userId)
    if (!settings.vacationEnabled) return false
    if (settings.vacationStartsAt && now < settings.vacationStartsAt) return false
    if (settings.vacationEndsAt && now > settings.vacationEndsAt) return false
    if (message.date < now.minus({ days: ANSWER_WITHIN_DAYS })) return false
    if (
      settings.vacationStartsAt &&
      message.date < settings.vacationStartsAt.minus({ minutes: 1 })
    ) {
      return false
    }

    // Robots, lists and other auto-replies get nothing.
    if (headers.autoSubmitted && headers.autoSubmitted.toLowerCase() !== 'no') return false
    if (headers.precedence && /bulk|list|junk/i.test(headers.precedence)) return false
    if (headers.listId || message.listUnsubscribe) return false

    const sender = message.replyTo[0] ?? message.from
    if (!sender?.address || NO_REPLY.test(sender.address)) return false

    const accounts = await MailAccount.query().where('userId', message.userId)
    const mine = new Set(
      accounts
        .map((a) => a.emailAddress)
        .filter(Boolean)
        .map((a) => a!.toLowerCase())
    )
    if (mine.has(sender.address.toLowerCase())) return false
    // Only mail addressed to you (not Bcc'd, not through a list).
    const addressed = [...message.to, ...message.cc].some((r) => mine.has(r.address.toLowerCase()))
    if (!addressed) return false

    if (settings.vacationContactsOnly) {
      const like = `%${sender.address.toLowerCase().replace(/[!%_]/g, (c) => `!${c}`)}%`
      const known = message.sealKey
        ? await ContactsService.wroteTo(message.userId, sender.address)
        : await db
            .from('mail_messages')
            .where('user_id', message.userId)
            .where('folder', 'sent')
            .whereRaw("lower(`to`) like ? escape '!'", [like])
            .first()
      if (!known) return false
    }

    // Kept encrypted, who got one is only kept as a hash.
    const address = message.sealKey
      ? MailSeal.hash(message.userId, sender.address.toLowerCase())
      : sender.address.toLowerCase()
    const last = await db
      .from('mail_vacation_replies')
      .where('user_id', message.userId)
      .where('address', address)
      .first()
    if (
      last &&
      DateTime.fromJSDate(new Date(last.sent_at)) > now.minus({ days: VACATION_REPEAT_DAYS })
    ) {
      return false
    }

    try {
      await this.send(settings, accounts, message, sender)
    } catch (error) {
      logger.warn({ err: error, messageId: message.id }, 'Vacation reply failed')
      return false
    }
    const sentAt = now.toUTC().toFormat('yyyy-MM-dd HH:mm:ss')
    if (last) {
      await db.from('mail_vacation_replies').where('id', last.id).update({ sent_at: sentAt })
    } else {
      await db
        .table('mail_vacation_replies')
        .insert({ user_id: message.userId, address, sent_at: sentAt })
    }
    return true
  }

  private static async send(
    settings: MailSettings,
    accounts: MailAccount[],
    message: Message,
    to: Address
  ) {
    const account = accounts.find((a) => a.id === message.mailAccountId && a.canSend) ?? null
    // Came to an account that can't send (or has since been removed): there's no right address to answer from.
    if (!account) throw new Error('That account has no outgoing server.')
    const user = await User.find(message.userId)
    const from = account.sender(user?.fullName ?? null)
    const subject = settings.vacationSubject?.trim() || `Auto: ${message.subject || '(No subject)'}`
    const references =
      [message.references, message.messageId].filter(Boolean).join(' ') || undefined
    const raw = await new MailComposer({
      from: formatAddress(from),
      to: formatAddress(to),
      subject,
      text: settings.vacationBody?.trim() || 'I’m away and will reply when I’m back.',
      inReplyTo: message.messageId ?? undefined,
      references,
      headers: { 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All' },
    })
      .compile()
      .build()

    await MailDeliveryService.deliverRaw(account, from, [to], raw)
  }
}
