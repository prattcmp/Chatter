import { BaseModel, column } from '@adonisjs/lucid/orm'
import type { DateTime } from 'luxon'
import { utc } from '#models/calendar/columns'

const bool = { consume: (value: unknown) => Boolean(value) }

/** A named, colored group of events (Personal, Work, ...). */
export default class Calendar extends BaseModel {
  static selfAssignPrimaryKey = true

  @column({ isPrimary: true })
  declare id: string

  @column()
  declare userId: number

  @column()
  declare name: string

  @column()
  declare color: string

  @column(bool)
  declare isDefault: boolean

  @column(bool)
  declare isVisible: boolean

  @column()
  declare position: number

  /** sha256 of the secret feed token, when the calendar has a private address. */
  @column({ serializeAs: null })
  declare feedTokenHash: string | null

  /** For a subscribed calendar: the .ics link its events come from. */
  @column({ serializeAs: null })
  declare sourceUrl: string | null

  @column.dateTime(utc)
  declare fetchedAt: DateTime | null

  /** Why the last refresh of the link failed, if it did. */
  @column()
  declare fetchError: string | null

  @column.dateTime({ ...utc, autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ ...utc, autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime

  @column.dateTime(utc)
  declare deletedAt: DateTime | null
}
