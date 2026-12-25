import { BaseModel, beforeSave, column } from '@adonisjs/lucid/orm'
import { DateTime } from 'luxon'
import { utc } from '#models/calendar/columns'
import { seriesEnd } from '#shared/calendar/recurrence'

const bool = { consume: (value: unknown) => Boolean(value) }
const json = <T>(fallback: T) => ({
  prepare: (value: T) => JSON.stringify(value ?? fallback),
  consume: (value: unknown): T => {
    if (typeof value !== 'string') return (value as T) ?? fallback
    try {
      return JSON.parse(value) as T
    } catch {
      return fallback
    }
  },
})

/**
 * An event, or a repeating series of them (see shared/recurrence.ts). An
 * occurrence changed on its own is a separate event that points back at its
 * series (recurringEventId) and the occurrence it replaces.
 */
export default class Event extends BaseModel {
  static table = 'calendar_events'
  static selfAssignPrimaryKey = true

  @column({ isPrimary: true })
  declare id: string

  @column()
  declare userId: number

  @column()
  declare calendarId: string

  @column()
  declare title: string

  @column()
  declare description: string | null

  @column()
  declare location: string | null

  @column()
  declare color: string | null

  @column()
  declare url: string | null

  @column(bool)
  declare busy: boolean

  @column(bool)
  declare allDay: boolean

  @column.dateTime(utc)
  declare startsAt: DateTime

  @column.dateTime(utc)
  declare endsAt: DateTime

  @column()
  declare timeZone: string

  @column()
  declare rrule: string | null

  @column(json<string[]>([]))
  declare exdates: string[]

  @column.dateTime(utc)
  declare seriesEndsAt: DateTime | null

  @column()
  declare recurringEventId: string | null

  @column.dateTime(utc)
  declare originalStartsAt: DateTime | null

  @column(json<number[]>([]))
  declare reminders: number[]

  /** The UID from a subscribed calendar's link. */
  @column()
  declare uid: string | null

  @column.dateTime({ ...utc, autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ ...utc, autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime

  @column.dateTime(utc)
  declare deletedAt: DateTime | null

  /** Keeps seriesEndsAt in step with the times and the rule, for range queries. */
  @beforeSave()
  static computeSeriesEnd(event: Event) {
    const end = seriesEnd({
      startsAt: event.startsAt.toUTC().toISO()!,
      endsAt: event.endsAt.toUTC().toISO()!,
      allDay: event.allDay,
      timeZone: event.timeZone,
      rrule: event.rrule,
    })
    event.seriesEndsAt = end ? DateTime.fromISO(end, { zone: 'utc' }) : null
  }

  /** The shape shared/recurrence.ts expands. */
  get schedule() {
    return {
      id: this.id,
      startsAt: this.startsAt.toUTC().toISO()!,
      endsAt: this.endsAt.toUTC().toISO()!,
      allDay: this.allDay,
      timeZone: this.timeZone,
      rrule: this.rrule,
      exdates: this.exdates,
    }
  }
}
