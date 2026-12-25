import { DateTime } from 'luxon'
import type User from '#models/user'
import UserModel from '#models/user'
import Calendar from '#models/calendar/calendar'
import CalendarShare from '#models/calendar/calendar_share'

/**
 * Calendars other people share with an email address. They wait here until
 * whoever signs in with that address says yes: a stranger's calendar
 * mustn't put events, or alarms that ring, on someone's phone. Sharing
 * doesn't look the address up either, so it never tells who has an account.
 */
export default class InvitationService {
  private static waiting(user: User) {
    return CalendarShare.query().whereNull('acceptedAt').where('email', user.email!.toLowerCase())
  }

  /** What's waiting for this account's email address, with whose it is. */
  static async pending(user: User) {
    if (!user.email) return []
    const shares = await this.waiting(user).orderBy('createdAt').limit(50)
    if (!shares.length) return []
    const calendars = await Calendar.query()
      .whereIn(
        'id',
        shares.map((share) => share.calendarId)
      )
      .whereNull('deletedAt')
    const owners = await UserModel.query().whereIn(
      'id',
      calendars.map((calendar) => calendar.userId)
    )
    return shares.flatMap((share) => {
      const calendar = calendars.find((c) => c.id === share.calendarId)
      const owner = owners.find((o) => o.id === calendar?.userId)
      return calendar && owner ? [{ share, calendar, owner }] : []
    })
  }

  static async accept(user: User, id: number) {
    const share = user.email ? await this.waiting(user).where('id', id).first() : null
    if (!share) return false
    share.merge({ userId: user.id, acceptedAt: DateTime.utc() })
    await share.save()
    return true
  }

  static async decline(user: User, id: number) {
    const share = user.email ? await this.waiting(user).where('id', id).first() : null
    await share?.delete()
    return Boolean(share)
  }
}
