import { DateTime } from 'luxon'
import { afterSave, BaseModel, beforeSave, belongsTo, column } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import Message from '#models/mail/message'
import MailSeal from '#services/mail/mail_seal'

export default class Attachment extends BaseModel {
  static table = 'mail_attachments'

  @beforeSave()
  static seal(file: Attachment) {
    return MailSeal.beforeSaveFile(file)
  }

  @afterSave()
  static sealed(file: Attachment) {
    MailSeal.afterSaveFile(file)
  }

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

  /** Encrypted like its message, under keys of its own (MailSeal). Null: kept as it is. */
  @column({ serializeAs: null })
  declare sealKey: string | null

  @column({ serializeAs: null })
  declare sealSalt: string | null

  @column({ serializeAs: null })
  declare sealedMeta: string | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @belongsTo(() => Message)
  declare message: BelongsTo<typeof Message>
}
