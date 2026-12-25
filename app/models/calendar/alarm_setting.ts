import { BaseModel, column } from '@adonisjs/lucid/orm'
import type { DateTime } from 'luxon'
import { utc } from '#models/calendar/columns'
import type { AlarmSettings } from '#shared/calendar/alarms'

/**
 * One account's alarm settings for a calendar, an event (or a whole series),
 * or a single occurrence. Unset fields fall back, as shared/alarms.ts says.
 */
export default class AlarmSetting extends BaseModel {
  static table = 'calendar_alarm_settings'
  static selfAssignPrimaryKey = true

  @column({ isPrimary: true })
  declare id: string

  @column()
  declare userId: number

  @column()
  declare calendarId: string

  @column()
  declare eventId: string | null

  @column()
  declare occurrenceStart: string | null

  @column({
    prepare: (value: AlarmSettings) => JSON.stringify(value ?? {}),
    consume: (value: unknown): AlarmSettings => {
      if (typeof value !== 'string') return (value as AlarmSettings) ?? {}
      try {
        return JSON.parse(value) as AlarmSettings
      } catch {
        return {}
      }
    },
  })
  declare settings: AlarmSettings

  @column.dateTime({ ...utc, autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ ...utc, autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime

  @column.dateTime(utc)
  declare deletedAt: DateTime | null
}
