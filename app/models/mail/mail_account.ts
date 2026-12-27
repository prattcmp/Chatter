import { DateTime } from 'luxon'
import encryption from '@adonisjs/core/services/encryption'
import { BaseModel, beforeCreate, column, hasMany } from '@adonisjs/lucid/orm'
import type { HasMany } from '@adonisjs/lucid/types/relations'
import type { Address } from '#shared/mail/addresses'
import { isYahooServer } from '#shared/mail/yahoo'
import MailAccountFolder from '#models/mail/mail_account_folder'

/** How many messages a new account keeps (database/migrations/1797000000008_add_mail_keep_count.ts). */
export const DEFAULT_KEEP_COUNT = 1000

/** Passwords are kept encrypted with APP_KEY and only decrypted to connect. */
const secret = {
  prepare: (value: string | null) => (value ? encryption.encrypt(value, undefined, 'mail') : null),
  consume: (value: string | null) =>
    value ? (encryption.decrypt<string>(value, 'mail') ?? null) : null,
}

/**
 * How an account signs in: a host and password (imap), OAuth with Google
 * or Microsoft (XOAUTH2), Yahoo's OAuth or an app password made there, or
 * Proton Mail Bridge on this server.
 */
export const MAIL_PROVIDERS = ['imap', 'google', 'microsoft', 'yahoo', 'proton'] as const
export type MailProvider = (typeof MAIL_PROVIDERS)[number]
export type OAuthProvider = 'google' | 'microsoft' | 'yahoo'

export default class MailAccount extends BaseModel {
  static table = 'mail_accounts'

  /** Both switches are on until someone turns them off. */
  @beforeCreate()
  static switchesOn(account: MailAccount) {
    account.inUnifiedInbox ??= true
    account.notify ??= true
  }

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare userId: number

  @column()
  declare provider: MailProvider

  /** Google, Microsoft and Yahoo's OAuth: the long-lived token that gets new access tokens. */
  @column({ serializeAs: null, ...secret })
  declare oauthRefreshToken: string | null

  @column({ serializeAs: null, ...secret })
  declare oauthAccessToken: string | null

  @column.dateTime()
  declare oauthExpiresAt: DateTime | null

  /** Proton, through the bridge that was once built into this server (proton_accounts). */
  @column()
  declare protonAccountId: number | null

  /** Proton: the account in Proton Mail Bridge on this server (services/mail/proton_mail/). */
  @column({ serializeAs: null })
  declare bridgeUserId: string | null

  /** When Bridge got it: mail from before is its history, whenever Bridge brings it in. */
  @column.dateTime({ serializeAs: null })
  declare bridgeSince: DateTime | null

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

  /** Whether its Inbox is part of the unified one. If not, it's only under its own name. */
  @column({ consume: Boolean })
  declare inUnifiedInbox: boolean

  /** Whether new mail in its Inbox shows a notification, on devices that have those on. */
  @column({ consume: Boolean })
  declare notify: boolean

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

  /** How many messages Chatter keeps for this account, across its folders; null: all (within the cap). */
  @column({ consume: (value) => (value === null ? null : Number(value)) })
  declare keepCount: number | null

  /** A new account keeps the default until its owner picks (the same as the column's). */
  @beforeCreate()
  static keepByDefault(account: MailAccount) {
    if (account.keepCount === undefined) account.keepCount = DEFAULT_KEEP_COUNT
  }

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

  /** Signs in with tokens. A Yahoo account does unless it has an app password. */
  get isOAuth() {
    if (this.provider === 'yahoo') return !this.imapPassword
    return this.provider === 'google' || this.provider === 'microsoft'
  }

  /** At Yahoo, whether it was added as Yahoo Mail or by hand with Yahoo's servers. */
  get isYahoo() {
    return this.provider === 'yahoo' || isYahooServer(this.imapHost)
  }

  /** Whether this server can. */
  get canFetch() {
    if (this.isOAuth) return Boolean(this.emailAddress && this.oauthRefreshToken)
    if (this.provider === 'proton') {
      return Boolean((this.bridgeUserId || this.protonAccountId) && this.imapPassword)
    }
    return Boolean(this.imapHost && this.imapUsername && this.imapPassword)
  }

  get canSend() {
    if (this.provider !== 'imap') return this.canFetch
    return Boolean(this.smtpHost && this.emailAddress)
  }

  /**
   * Whether the provider files a copy of sent mail itself: Gmail, Microsoft
   * 365 (Sent Items) and Proton do, so Chatter mustn't add a second one.
   * Yahoo doesn't say, so its Sent folder is looked in first (MailDeliveryService).
   */
  get keepsSentCopy() {
    if (this.isYahoo) return false
    return (
      this.provider !== 'imap' || /(^|\.)gmail\.com$|googlemail\.com$/i.test(this.imapHost ?? '')
    )
  }
}
