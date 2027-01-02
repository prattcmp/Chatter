import logger from '@adonisjs/core/services/logger'
import mail from '@adonisjs/mail/services/main'
import ContactTakenNotification from '#mails/contact_taken_notification'
import User from '#models/user'
import { type Limit, takeAll } from '#services/limits'

/**
 * How many times an email or number may be asked to be added, by everyone
 * together. `network` (see networkOf) also gets its own, smaller share, so
 * one visitor can't use up the rest.
 */
export function addLimits(contact: string, network: string): Limit[] {
  return [
    { key: `add_contact:${network}:${contact}`, requests: 3, duration: '24 hours' },
    { key: `add_contact:${contact}`, requests: 6, duration: '24 hours' },
  ]
}

/** Notices one email gets, whoever asks and however often. */
const noticeLimits = (contact: string): Limit[] => [
  { key: `contact_taken_day:${contact}`, requests: 1, duration: '24 hours' },
  { key: `contact_taken_month:${contact}`, requests: 3, duration: '30 days' },
]

/** What someone reads when their email was entered on another account. */
export function takenNotice(kind: 'email') {
  return [
    `An attempt was made to add this ${kind} to another account, but it is already attached to an account.`,
    `If this was you, remove this ${kind} or delete the account associated with it and try again.`,
    "If this wasn't you, no action is needed.",
  ]
}

/**
 * Adding an email that already belongs to another account. The person adding
 * it is never told: they see what they'd see for any other. The inbox gets a
 * notice instead, so only its owner knows. (A phone number moves instead, once
 * its code comes back: see PhoneService.)
 *
 * Call these from `afterResponse`: neither what they find nor the time they
 * take may show in the answer.
 */
export default class ContactTakenService {
  static async isTaken(user: User, column: 'email' | 'phone', value: string) {
    return Boolean(await User.query().where(column, value).whereNot('id', user.id).first())
  }

  static async tellEmail(email: string) {
    if (!(await this.mayTell(email))) return
    await mail.send(new ContactTakenNotification(email, takenNotice('email')))
  }

  private static async mayTell(contact: string) {
    if (await takeAll(noticeLimits(contact))) return true
    logger.info('Taken contact not told again: it was told recently')
    return false
  }
}
