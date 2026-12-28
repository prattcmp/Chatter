import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

/**
 * One Always on mailbox's own vacation reply (vacation_service.ts). While
 * it's on, that mailbox gets this one instead of the one for all of them
 * (MailSettings), dates and all.
 */
export default class MailAccountVacation extends BaseModel {
  static table = 'mail_account_vacations'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare mailAccountId: number

  @column({ consume: Boolean })
  declare enabled: boolean

  @column.dateTime()
  declare startsAt: DateTime | null

  @column.dateTime()
  declare endsAt: DateTime | null

  @column()
  declare subject: string | null

  @column()
  declare body: string | null

  @column({ consume: Boolean })
  declare contactsOnly: boolean

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
