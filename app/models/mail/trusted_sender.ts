import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

/** A sender whose pictures from elsewhere are always shown. */
export default class TrustedSender extends BaseModel {
  static table = 'mail_trusted_senders'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare userId: number

  @column()
  declare address: string

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime
}
