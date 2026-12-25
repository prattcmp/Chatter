import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

/** One person's email settings: the vacation auto-reply (vacation_service.ts). */
export default class MailSettings extends BaseModel {
  static table = 'mail_settings'
  static selfAssignPrimaryKey = true

  @column({ isPrimary: true })
  declare userId: number

  @column({ consume: Boolean })
  declare vacationEnabled: boolean

  @column.dateTime()
  declare vacationStartsAt: DateTime | null

  @column.dateTime()
  declare vacationEndsAt: DateTime | null

  @column()
  declare vacationSubject: string | null

  @column()
  declare vacationBody: string | null

  @column({ consume: Boolean })
  declare vacationContactsOnly: boolean

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  /** Theirs, or the defaults (not saved until something changes). */
  static async for(userId: number) {
    const saved = await this.find(userId)
    if (saved) return saved
    return new this().merge({ userId, vacationEnabled: false, vacationContactsOnly: false })
  }
}
