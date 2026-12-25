import type { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'
import { utc } from '#models/calendar/columns'

/** How one person's calendar works, the same on every device. */
export default class CalendarSettings extends BaseModel {
  static table = 'calendar_settings'
  static selfAssignPrimaryKey = true

  @column({ isPrimary: true })
  declare userId: number

  /** IANA zone the calendar is shown in, e.g. "America/New_York". */
  @column()
  declare timeZone: string

  /** 0 = Sunday, 1 = Monday, 6 = Saturday. */
  @column()
  declare weekStart: number

  /** Minutes before a timed event for a new event's reminder; null = none. */
  @column()
  declare defaultReminder: number | null

  /** Length of a new timed event, in minutes. */
  @column()
  declare defaultDuration: number

  @column.dateTime({ ...utc, autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ ...utc, autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime
}
