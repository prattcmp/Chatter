import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

/** A device that brings mail in: an iPhone, a computer, or the website for a while. See MailDeviceService. */
export default class MailDevice extends BaseModel {
  static table = 'mail_devices'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare userId: number

  @column({ serializeAs: null })
  declare keyHash: string

  /** The website, open in a browser. */
  @column({ consume: Boolean })
  declare website: boolean

  @column.dateTime()
  declare expiresAt: DateTime

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
