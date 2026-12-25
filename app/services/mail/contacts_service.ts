import { DateTime } from 'luxon'
import type { Address } from '#shared/mail/addresses'
import Contact from '#models/mail/contact'

/** Writing to someone counts more than hearing from them. */
const SENT_SCORE = 3
const RECEIVED_SCORE = 1

/**
 * People you've written to or heard from, collected as mail goes and
 * comes, for suggestions as you type an address.
 */
export default class ContactsService {
  static recordSent(userId: number, recipients: Address[]) {
    return this.record(userId, recipients, SENT_SCORE)
  }

  static recordReceived(userId: number, sender: Address | null) {
    return sender ? this.record(userId, [sender], RECEIVED_SCORE) : Promise.resolve()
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
