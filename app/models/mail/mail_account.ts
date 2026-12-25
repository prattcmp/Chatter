import { DateTime } from 'luxon'
import encryption from '@adonisjs/core/services/encryption'
import { BaseModel, column, hasMany } from '@adonisjs/lucid/orm'
import type { HasMany } from '@adonisjs/lucid/types/relations'
import type { Address } from '#shared/mail/addresses'
import MailAccountFolder from '#models/mail/mail_account_folder'

/** Passwords are kept encrypted with APP_KEY and only decrypted to connect. */
const secret = {
  prepare: (value: string | null) => (value ? encryption.encrypt(value, undefined, 'mail') : null),
  consume: (value: string | null) =>
    value ? (encryption.decrypt<string>(value, 'mail') ?? null) : null,
}

export default class MailAccount extends BaseModel {
  static table = 'mail_accounts'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare userId: number

  /** The address this account sends as (and the IMAP login, unless one is set). */
  @column()
  declare emailAddress: string | null

  @column()
  declare displayName: string | null

  /** Added below new messages and replies written from this account. */
  @column()
  declare signature: string | null

  @column({ consume: Boolean })
  declare isDefault: boolean

  @column()
  declare imapHost: string | null

  @column()
  declare imapPort: number | null

  @column({ consume: Boolean })
  declare imapSecure: boolean

  @column()
  declare imapUsername: string | null

  @column({ serializeAs: null, ...secret })
  declare imapPassword: string | null

  @column.dateTime()
  declare lastSyncedAt: DateTime | null

  @column()
  declare lastSyncError: string | null

  @column()
  declare smtpHost: string | null

  @column()
  declare smtpPort: number | null

  @column({ consume: Boolean })
  declare smtpSecure: boolean

  @column()
  declare smtpUsername: string | null

  @column({ serializeAs: null, ...secret })
  declare smtpPassword: string | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  @hasMany(() => MailAccountFolder)
  declare folders: HasMany<typeof MailAccountFolder>

  /** How the account is named in lists: its address, else its server. */
  get label() {
    return (
      this.emailAddress || this.imapUsername || this.imapHost || this.smtpHost || 'Mail account'
    )
  }

  /** Who mail from this account is from. */
  sender(fullName: string | null): Address {
    return { name: this.displayName ?? fullName ?? '', address: this.emailAddress! }
  }

  get canFetch() {
    return Boolean(this.imapHost && this.imapUsername && this.imapPassword)
  }

  get canSend() {
    return Boolean(this.smtpHost && this.emailAddress)
  }
}
