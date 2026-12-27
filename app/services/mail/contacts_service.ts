import { DateTime } from 'luxon'
import type { Address } from '#shared/mail/addresses'
import Contact from '#models/mail/contact'
import MailSeal from '#services/mail/mail_seal'

/** Writing to someone counts more than hearing from them. */
const SENT_SCORE = 3
const RECEIVED_SCORE = 1

/**
 * People you've written to or heard from, collected as mail goes and
 * comes, for suggestions as you type an address.
 *
 * For people whose mail is kept encrypted, only a hash of who they've written
 * to is kept, to tell whether a sender is one of them (the vacation reply's
 * "only people I've written to"). Their devices make the suggestions.
 */
export default class ContactsService {
  static async recordSent(userId: number, recipients: Address[]) {
    if (await MailSeal.keyOf(userId)) return this.recordHashed(userId, recipients)
    return this.record(userId, recipients, SENT_SCORE)
  }

  static async recordReceived(userId: number, sender: Address | null) {
    if (!sender || (await MailSeal.keyOf(userId))) return
    return this.record(userId, [sender], RECEIVED_SCORE)
  }

  static async recordHashed(userId: number, recipients: Address[]) {
    for (const { address } of recipients) {
      const hash = MailSeal.hash(userId, address.toLowerCase())
      await Contact.firstOrCreate(
        { userId, address: hash },
        { userId, address: hash, name: null, score: 0, lastSeenAt: DateTime.now() }
      )
    }
  }

  /** Whether someone whose mail is kept encrypted has written to an address. */
  static async wroteTo(userId: number, address: string) {
    const hash = MailSeal.hash(userId, address.toLowerCase())
    return Boolean(await Contact.query().where('userId', userId).where('address', hash).first())
  }

  private static async record(userId: number, people: Address[], score: number) {
    for (const person of people) {
      const address = person.address.toLowerCase()
      const contact = await Contact.query()
        .where('userId', userId)
        .where('address', address)
        .first()
      if (contact) {
        contact.score += score
        if (person.name) contact.name = person.name
        contact.lastSeenAt = DateTime.now()
        await contact.save()
      } else {
        await Contact.create({
          userId,
          address,
          name: person.name || null,
          score,
          lastSeenAt: DateTime.now(),
        })
      }
    }
  }

  /** The best matches for what's being typed: name or address, most written-to first. */
  static async search(userId: number, query: string, limit = 8) {
    if (await MailSeal.keyOf(userId)) return []
    const like = `%${query
      .trim()
      .toLowerCase()
      .replace(/[!%_]/g, (c) => `!${c}`)}%`
    const contacts = await Contact.query()
      .where('userId', userId)
      .where((q) => {
        q.whereRaw("lower(address) like ? escape '!'", [like]).orWhereRaw(
          "lower(coalesce(name, '')) like ? escape '!'",
          [like]
        )
      })
      .orderBy('score', 'desc')
      .orderBy('lastSeenAt', 'desc')
      .limit(limit)
    return contacts.map((c) => ({ name: c.name ?? '', address: c.address }))
  }
}
