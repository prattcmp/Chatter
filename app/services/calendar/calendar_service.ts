import { randomUUID } from 'node:crypto'
import { DateTime } from 'luxon'
import Calendar from '#models/calendar/calendar'
import Event from '#models/calendar/event'
import CalendarSettings from '#models/calendar/calendar_settings'
import type User from '#models/user'
import { transact } from '#services/database'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/** Calendars everyone starts with. */
const STARTERS = [
  { name: 'Personal', color: '#6a8cff', isDefault: true },
  { name: 'Work', color: '#3ecf8e', isDefault: false },
]

export default class CalendarService {
  /**
   * The account's settings, made with its first calendars the first time the
   * Calendar tab is opened.
   */
  static async open(user: User, timeZone?: string) {
    const found = await CalendarSettings.find(user.id)
    if (found) return found
    return transact(async (trx) => {
      // Two devices opening it at once: the first one made everything.
      const existing = await CalendarSettings.find(user.id, { client: trx })
      if (existing) return existing
      const settings = await CalendarSettings.create(
        {
          userId: user.id,
          timeZone: timeZone ?? 'UTC',
          weekStart: 0,
          defaultReminder: 10,
          defaultDuration: 60,
        },
        { client: trx }
      )
      for (const [position, starter] of STARTERS.entries()) {
        await Calendar.create(
          { id: randomUUID(), userId: user.id, position, isVisible: true, ...starter },
          { client: trx }
        )
      }
      return settings
    })
  }

  /** The account's calendars that haven't been deleted, in order. */
  static live(user: User) {
    return Calendar.query()
      .where('userId', user.id)
      .whereNull('deletedAt')
      .orderBy('position')
      .orderBy('createdAt')
  }

  /** Makes this the only default calendar of its account. */
  static async makeDefault(calendar: Calendar, trx: TransactionClientContract) {
    const others = await Calendar.query({ client: trx })
      .where('userId', calendar.userId)
      .where('isDefault', true)
      .whereNot('id', calendar.id)
    for (const other of others) {
      other.isDefault = false
      await other.useTransaction(trx).save()
    }
    calendar.isDefault = true
  }

  /**
   * Deletes a calendar and its events (kept as tombstones for sync). Another
   * calendar becomes the default if this one was.
   */
  static async remove(calendar: Calendar, trx: TransactionClientContract) {
    const now = DateTime.utc()
    calendar.deletedAt = now
    const wasDefault = calendar.isDefault
    calendar.isDefault = false
    await calendar.useTransaction(trx).save()

    const events = await Event.query({ client: trx })
      .where('calendarId', calendar.id)
      .whereNull('deletedAt')
    for (const event of events) {
      event.deletedAt = now
      await event.useTransaction(trx).save()
    }

    if (wasDefault) {
      const next = await Calendar.query({ client: trx })
        .where('userId', calendar.userId)
        .whereNull('deletedAt')
        .whereNull('sourceUrl')
        .orderBy('position')
        .first()
      if (next) {
        next.isDefault = true
        await next.useTransaction(trx).save()
      }
    }
  }
}
