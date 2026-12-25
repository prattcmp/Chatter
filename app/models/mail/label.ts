import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'
import type { FlagColor } from '#shared/mail/flags'

/** A label (tag) of your own: a name and a color, on as many messages as you like. */
export default class Label extends BaseModel {
  static table = 'mail_labels'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare userId: number

  @column()
  declare name: string

  @column()
  declare color: FlagColor

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
