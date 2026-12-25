import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

export default class Contact extends BaseModel {
  static table = 'mail_contacts'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare userId: number

  @column()
  declare address: string

  @column()
  declare name: string | null

  @column()
  declare score: number

  @column.dateTime()
  declare lastSeenAt: DateTime
}
