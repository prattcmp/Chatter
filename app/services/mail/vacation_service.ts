import { DateTime } from 'luxon'
import MailComposer from 'nodemailer/lib/mail-composer'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import { formatAddress, type Address } from '#shared/mail/addresses'
import Message from '#models/mail/message'
import User from '#models/user'
import MailSettings from '#models/mail/mail_settings'
import MailAccount from '#models/mail/mail_account'
import MailAccountVacation from '#models/mail/mail_account_vacation'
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

/** What answering a message takes: nothing it says. */
export type Incoming = IncomingHeaders & {
  from: Address | null
  replyTo: Address[]
  to: Address[]
  cc: Address[]
  subject: string
  messageId: string | null
  references: string | null
  listUnsubscribe: string | null
  /** ISO 8601. */
  date: string | null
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
    const settings = await this.settingsFor(message)
    if (!settings.enabled) return false
    if (settings.startsAt && now < settings.startsAt) return false
    if (settings.endsAt && now > settings.endsAt) return false

    const accounts = await MailAccount.query().where('userId', message.userId)
    const mine = accounts.flatMap((a) => a.emailAddress ?? [])
    const letter: Incoming = { ...lettersPart(message), ...headers }
    const sender = answerable(letter, mine, settings.startsAt, now)
    if (!sender) return false

    if (settings.contactsOnly) {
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

    const reply = { subject: settings.subject, body: settings.body }
    const account = accounts.find((a) => a.id === message.mailAccountId && a.canSend) ?? null
    try {
      // Came to an account that can't send (or has since been removed): there's no right address to answer from.
      if (!account) throw new Error('That account has no outgoing server.')
      return await this.once(message.userId, sender, Boolean(message.sealKey), now, () =>
        this.send(message.userId, account, reply, letter, sender)
      )
    } catch (error) {
      logger.warn({ err: error, messageId: message.id }, 'Vacation reply failed')
      return false
    }
  }

  /**
   * Which reply a message gets: its mailbox's own while that's on (dates and
   * all, even before its first day), else the one for all of them.
   */
  static async settingsFor(message: Message) {
    const own = message.mailAccountId
      ? await MailAccountVacation.findBy('mailAccountId', message.mailAccountId)
      : null
    if (own?.enabled) return own
    const all = await MailSettings.for(message.userId)
    return {
      enabled: all.vacationEnabled,
      startsAt: all.vacationStartsAt,
      endsAt: all.vacationEndsAt,
      subject: all.vacationSubject,
      body: all.vacationBody,
      contactsOnly: all.vacationContactsOnly,
    }
  }

  /** The same for a Private mailbox (MailResponders), of which this server has only `letter`. */
  static async answer(
    userId: number,
    account: MailAccount,
    { startsAt, ...reply }: Reply & { startsAt: DateTime },
    letter: Incoming,
    now = DateTime.now()
  ) {
    const sender = answerable(letter, [account.emailAddress!], startsAt, now)
    if (!sender) return false
    return this.once(userId, sender, true, now, () =>
      this.send(userId, account, reply, letter, sender)
    )
  }

  /** Not again within a few days. `hashed`: who got one is only kept as a hash. */
  private static async once(
    userId: number,
    sender: Address,
    hashed: boolean,
    now: DateTime,
    send: () => Promise<void>
  ) {
    const plain = sender.address.toLowerCase()
    const address = hashed ? MailSeal.hash(userId, plain) : plain
    const replies = () => db.from('mail_vacation_replies').where({ user_id: userId, address })
    const last = await replies().first()
    const repeat = now.minus({ days: VACATION_REPEAT_DAYS })
    if (last && DateTime.fromJSDate(new Date(last.sent_at)) > repeat) return false
    await send()
    const sentAt = now.toUTC().toFormat('yyyy-MM-dd HH:mm:ss')
    if (last) await replies().update({ sent_at: sentAt })
    else {
      await db.table('mail_vacation_replies').insert({ user_id: userId, address, sent_at: sentAt })
    }
    return true
  }

  private static async send(
    userId: number,
    account: MailAccount,
    reply: Reply,
    letter: Incoming,
    to: Address
  ) {
    const user = await User.find(userId)
    const from = account.sender(user?.fullName ?? null)
    const subject = reply.subject?.trim() || `Auto: ${letter.subject || '(No subject)'}`
    const references = [letter.references, letter.messageId].filter(Boolean).join(' ') || undefined
    const raw = await new MailComposer({
      from: formatAddress(from),
      to: formatAddress(to),
      subject,
      text: reply.body?.trim() || 'I’m away and will reply when I’m back.',
      inReplyTo: letter.messageId ?? undefined,
      references,
      headers: { 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All' },
    })
      .compile()
      .build()

    await MailDeliveryService.deliverRaw(account, from, [to], raw)
  }
}

type Reply = { subject: string | null; body: string | null }

const lettersPart = (message: Message) => {
  const { from, replyTo, to, cc, subject, messageId, references, listUnsubscribe } = message
  const date = message.date.toISO()
  return { from, replyTo, to, cc, subject, messageId, references, listUnsubscribe, date }
}

/** Who gets an answer to a message, if it's from a person, to one of `mine`, and new. */
function answerable(letter: Incoming, mine: string[], since: DateTime | null, now: DateTime) {
  const date = letter.date ? DateTime.fromISO(letter.date) : null
  if (!date?.isValid || date < now.minus({ days: ANSWER_WITHIN_DAYS })) return null
  if (since && date < since.minus({ minutes: 1 })) return null

  // Robots, lists and other auto-replies get nothing.
  if (letter.autoSubmitted && letter.autoSubmitted.toLowerCase() !== 'no') return null
  if (letter.precedence && /bulk|list|junk/i.test(letter.precedence)) return null
  if (letter.listId || letter.listUnsubscribe) return null

  const sender = letter.replyTo[0] ?? letter.from
  if (!sender?.address || NO_REPLY.test(sender.address)) return null
  const own = new Set(mine.map((address) => address.toLowerCase()))
  if (own.has(sender.address.toLowerCase())) return null
  // Only mail addressed to you (not Bcc'd, not through a list).
  if (![...letter.to, ...letter.cc].some((r) => own.has(r.address.toLowerCase()))) return null
  return sender
}
