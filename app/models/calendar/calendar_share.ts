import { BaseModel, column } from '@adonisjs/lucid/orm'
import type { DateTime } from 'luxon'
import { utc } from '#models/calendar/columns'

const bool = { consume: (value: unknown) => Boolean(value) }

export type ShareRole = 'view' | 'edit'

/** A calendar shared with someone else (see the migration). */
export default class CalendarShare extends BaseModel {
  static table = 'calendar_shares'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare calendarId: string

  @column()
  declare email: string

  @column()
  declare userId: number | null

  @column()
  declare role: ShareRole

  @column(bool)
  declare isVisible: boolean

  @column()
  declare color: string | null

  /** When they said yes. Until then it's only an invitation: nothing shows or rings. */
  @column.dateTime(utc)
  declare acceptedAt: DateTime | null

  @column.dateTime({ ...utc, autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ ...utc, autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime
}
