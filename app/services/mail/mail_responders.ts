import type { ImapFlow } from 'imapflow'
import { DateTime } from 'luxon'
import logger from '@adonisjs/core/services/logger'
import { nodeHost } from '#shared/mail/device/node_host'
import { readMessage } from '#shared/mail/device/read_message'
import MailAccount from '#models/mail/mail_account'
import MailResponder from '#models/mail/mail_responder'
import { withImap } from '#services/mail/imap_connection'
import { mailServerProblem } from '#services/mail/plain_errors'
import { storedTime } from '#services/database'
import VacationService, { type Incoming } from '#services/mail/vacation_service'

/** How often each Inbox is looked at. */
const EVERY_MINUTES = 5
/** Answered in one look, at most: a flood isn't mail from people. */
const MOST_AT_ONCE = 50
/** What's read of a message: enough to answer it, and nothing it says. */
const HEADERS = [
  'from',
  'reply-to',
  'to',
  'cc',
  'subject',
  'date',
  'message-id',
  'references',
  'auto-submitted',
  'precedence',
  'list-id',
  'list-unsubscribe',
]

const decoder = nodeHost()

/**
 * Vacation replies for Private mailboxes at a provider that has none of its
 * own to turn on (Gmail and Microsoft 365 do, and send theirs themselves).
 *
 * Someone has to be there to answer while the person's devices are off, so
 * this server is, once they agreed to that: for the dates they picked, it has
 * the mailbox's sign-in, and looks at who wrote. It reads only those lines at
 * the top of each new message (HEADERS), keeps none of them, and stores who
 * got an answer as a hash. Then the row goes, and the sign-in with it.
 */
export default class MailResponders {
  private static looking = new Set<number>()

  static async run(now = DateTime.now()) {
    const ended = MailResponder.query()
    await ended.where('endsAt', '<=', storedTime(now)).delete()
    const query = MailResponder.query()
    const due = await query
      .where('startsAt', '<=', storedTime(now))
      .where((when) => {
        when
          .whereNull('checkedAt')
          .orWhere('checkedAt', '<=', storedTime(now.minus({ minutes: EVERY_MINUTES })))
      })
      .orderBy('checkedAt')
      .limit(20)
    // A slow mail server doesn't hold up everything else that's scheduled.
    return Promise.all(due.map((one) => this.look(one, now)))
  }

  /** Answers what came since the last look. */
  static async look(responder: MailResponder, now = DateTime.now()) {
    if (this.looking.has(responder.id)) return 0
    this.looking.add(responder.id)
    let answered = 0
    let problem: string | null = null
    try {
      const account = accountOf(responder)
      const { letters, seen } = await withImap(account, (client) => this.newIn(client, responder))
      // Only once it's all here: a connection lost on the way is looked at again.
      responder.merge(seen)
      for (const letter of letters.slice(0, MOST_AT_ONCE)) {
        if (await VacationService.answer(responder.userId, account, responder, letter, now)) {
          answered++
        }
      }
    } catch (error) {
      logger.warn({ err: error, responder: responder.id }, 'Looking for mail to answer failed')
      problem = mailServerProblem(error, 'incoming').slice(0, 500)
    } finally {
      this.looking.delete(responder.id)
    }
    const { uidValidity, lastUid } = responder
    const change = { uidValidity, lastUid, problem, checkedAt: now }
    // It may have been turned off meanwhile: then nothing of it comes back.
    const still = await MailResponder.find(responder.id)
    if (still) await still.merge(change).save()
    return answered
  }

  private static async newIn(client: ImapFlow, responder: MailResponder) {
    const lock = await client.getMailboxLock('INBOX', { readOnly: true })
    try {
      const box = client.mailbox as { uidValidity: bigint; uidNext: number }
      const uidValidity = Number(box.uidValidity)
      const from = responder.uidValidity === uidValidity ? responder.lastUid : null
      const seen = { uidValidity, lastUid: box.uidNext - 1 }
      const letters: Incoming[] = []
      // From when it was turned on: what's there already isn't answered.
      if (from === null || box.uidNext <= from + 1) return { letters, seen }
      const range = { uid: `${from + 1}:${box.uidNext - 1}` }
      for await (const { uid, headers } of client.fetch(range, { uid: true, headers: HEADERS })) {
        if (uid > from && headers) letters.push(readMessage(headers, decoder))
      }
      return { letters, seen }
    } finally {
      lock.release()
    }
  }
}

/** Just enough of an account to connect with, never saved. */
function accountOf({ userId, address, name, access }: MailResponder) {
  if (!access) throw new Error('No sign-in')
  const { incoming, outgoing } = access
  return new MailAccount().fill({
    ...{ userId, provider: 'imap', emailAddress: address, displayName: name },
    ...{ imapHost: incoming.host, imapPort: incoming.port, imapSecure: incoming.secure },
    ...{ imapUsername: incoming.user, imapPassword: incoming.password },
    ...{ smtpHost: outgoing.host, smtpPort: outgoing.port, smtpSecure: outgoing.secure },
    ...{ smtpUsername: outgoing.user, smtpPassword: outgoing.password },
  })
}
