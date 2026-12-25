import { DateTime } from 'luxon'
import { BaseModel, belongsTo, column } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import Message from '#models/mail/message'

export default class Attachment extends BaseModel {
  static table = 'mail_attachments'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare messageId: number

  @column()
  declare filename: string

  @column()
  declare contentType: string

  @column()
  declare size: number

  @column()
  declare contentId: string | null

  /** The file itself; left out of JSON (the app downloads it separately). */
  @column({ serializeAs: null })
  declare content: Buffer

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @belongsTo(() => Message)
  declare message: BelongsTo<typeof Message>
}
