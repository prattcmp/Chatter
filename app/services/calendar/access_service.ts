import { Exception } from '@adonisjs/core/exceptions'
import Calendar from '#models/calendar/calendar'
import CalendarShare from '#models/calendar/calendar_share'
import User from '#models/user'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

export type Role = 'owner' | 'edit' | 'view'
const RANK: Record<Role, number> = { view: 0, edit: 1, owner: 2 }

/** A calendar as one account sees it: its own, or shared with it (and accepted). */
export interface Access {
  calendar: Calendar
  role: Role
  share: CalendarShare | null
  owner: User | null
}

/**
 * Who may see and change which calendars: an account's own, and the ones
 * shared with it (view or edit). Every event query goes through here.
 */
export default class AccessService {
  /** Every calendar the account can see, with its role. */
  static async all(user: User, trx?: TransactionClientContract): Promise<Access[]> {
    const own = await Calendar.query({ client: trx })
      .where('userId', user.id)
      .whereNull('deletedAt')
      .orderBy('position')
      .orderBy('createdAt')
    const shares = await CalendarShare.query({ client: trx })
      .where('userId', user.id)
      .whereNotNull('acceptedAt')
    const shared = shares.length
      ? await Calendar.query({ client: trx })
          .whereIn(
            'id',
            shares.map((s) => s.calendarId)
          )
          .whereNull('deletedAt')
      : []
    const owners = shared.length
      ? await User.query({ client: trx }).whereIn('id', [...new Set(shared.map((c) => c.userId))])
      : []
    return [
      ...own.map((calendar) => ({ calendar, role: 'owner' as Role, share: null, owner: null })),
      ...shared.map((calendar) => ({
        calendar,
        role: shares.find((s) => s.calendarId === calendar.id)!.role as Role,
        share: shares.find((s) => s.calendarId === calendar.id)!,
        owner: owners.find((o) => o.id === calendar.userId) ?? null,
      })),
    ]
  }

  /** Ids of calendars the account can see (or change, with `need: 'edit'`). */
  static async ids(user: User, need: Role = 'view', trx?: TransactionClientContract) {
    const all = await this.all(user, trx)
    return all
      .filter((a) => RANK[a.role] >= RANK[need])
      .filter((a) => need !== 'edit' || !a.calendar.sourceUrl)
      .map((a) => a.calendar.id)
  }

  /**
   * One calendar, if the account may do what `need` says with it. Not seeing
   * it at all is a 404; seeing but not being allowed is a 403.
   */
  static async calendar(user: User, id: string, need: Role, trx?: TransactionClientContract) {
    const all = await this.all(user, trx)
    const access = all.find((a) => a.calendar.id === id)
    if (!access) throw new Exception('Calendar not found', { status: 404, code: 'E_NOT_FOUND' })
    if (RANK[access.role] < RANK[need]) {
      throw new Exception(
        need === 'owner'
          ? 'Only the owner of this calendar can do that'
          : 'This calendar is shared with you to view only',
        { status: 403, code: 'E_FORBIDDEN' }
      )
    }
    // A subscribed calendar's events come from its link, so nobody changes
    // them here (the owner can still rename, recolor or delete it).
    if (need === 'edit' && access.calendar.sourceUrl) {
      throw new Exception(
        'Events in a subscribed calendar come from its link and can’t be changed here',
        {
          status: 403,
          code: 'E_FORBIDDEN',
        }
      )
    }
    return access
  }
}
