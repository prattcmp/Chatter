import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

/** An iPhone that has mail ready before its app opens. See MailDeviceService. */
export default class MailDevice extends BaseModel {
  static table = 'mail_devices'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare userId: number

  @column({ serializeAs: null })
  declare keyHash: string

  /** It fetches mail itself, for Private mailboxes this server knows nothing of. */
  @column({ consume: Boolean })
  declare fetches: boolean

  @column.dateTime()
  declare expiresAt: DateTime

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
