import { DateTime } from 'luxon'
import { afterSave, BaseModel, beforeSave, column, hasMany, manyToMany } from '@adonisjs/lucid/orm'
import type { HasMany, ManyToMany } from '@adonisjs/lucid/types/relations'
import type { FlagColor } from '#shared/mail/flags'
import Label from '#models/mail/label'
import type { Address } from '#shared/mail/addresses'
import type { Folder } from '#shared/mail/folders'
import Attachment from '#models/mail/attachment'
import MailSeal from '#services/mail/mail_seal'

/** Address lists are kept as JSON text (works the same on SQLite and MySQL). */
const addressList = {
  prepare: (value: Address[]) => JSON.stringify(value ?? []),
  consume: (value: string | Address[] | null): Address[] => {
    if (Array.isArray(value)) return value
    try {
      const parsed = JSON.parse(value ?? '[]')
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  },
}

export type MessageSource = 'composed' | 'imap'

export default class Message extends BaseModel {
  static table = 'mail_messages'

  /** For people whose mail is kept encrypted, what it says is never written as it is. */
  @beforeSave()
  static seal(message: Message) {
    return MailSeal.beforeSave(message)
  }

  @afterSave()
  static sealed(message: Message) {
    MailSeal.afterSave(message)
  }

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare userId: number

  @column()
  declare folder: Folder

  @column()
  declare previousFolder: Folder | null

  @column()
  declare messageId: string | null

  @column()
  declare inReplyTo: string | null

  @column()
  declare references: string | null

  @column()
  declare fromName: string | null

  @column()
  declare fromAddress: string | null

  @column(addressList)
  declare to: Address[]

  @column(addressList)
  declare cc: Address[]

  @column(addressList)
  declare bcc: Address[]

  @column(addressList)
  declare replyTo: Address[]

  @column()
  declare subject: string

  @column()
  declare textBody: string

  @column()
  declare htmlBody: string | null

  @column()
  declare snippet: string

  @column({ consume: Boolean })
  declare isRead: boolean

  /** Flagged (shown as a flag in the app; Flagged on an IMAP server). */
  @column({ consume: Boolean })
  declare isStarred: boolean

  /** With folder "custom": which of your folders it's in. */
  @column()
  declare customFolderId: number | null

  /** Your answer to a calendar invite in it. */
  @column()
  declare inviteResponse: 'accepted' | 'tentative' | 'declined' | null

  /** A flagged message's color (null: not flagged). */
  @column()
  declare flagColor: FlagColor | null

  @column()
  declare source: MessageSource

  @column({ consume: (value) => (value === null ? null : Number(value)) })
  declare imapUid: number | null

  /** The mail account it came from or is sent with (null: that account was removed). */
  @column()
  declare mailAccountId: number | null

  /** The IMAP folder it's in on that account's server. */
  @column()
  declare imapPath: string | null

  /** Shared by the messages of one conversation. */
  @column()
  declare threadKey: string | null

  /** The rule that filed it, if one did. */
  @column()
  declare filteredByRuleId: number | null

  /** Rules that ask the local AI, which its owner's desktop app has yet to (RulesService.settle). */
  @column({
    serializeAs: null,
    prepare: (value: number[] | null) => (value?.length ? JSON.stringify(value) : null),
    consume: (value) => (typeof value === 'string' ? JSON.parse(value) : (value ?? null)),
  })
  declare rulesWaiting: number[] | null

  /** Bytes it took to bring in from its mail server (0: written here). See MailQuota. */
  @column({ consume: (value) => Number(value ?? 0) })
  declare rawSize: number

  /** In Scheduled: when it goes out (null once it has started sending). */
  @column.dateTime()
  declare sendAt: DateTime | null

  /** Why a scheduled send failed (it went back to Drafts). */
  @column()
  declare sendError: string | null

  /** 'devices': one of its owner's devices sends it (SealedOutbox), not this server. */
  @column()
  declare sendBy: 'devices' | null

  /** The attempt at sending it, if one began. */
  @column({ serializeAs: null })
  declare sendClaim: string | null

  @column.dateTime()
  declare sendClaimedAt: DateTime | null

  /** That attempt never said how it ended, or couldn't tell. */
  @column.dateTime()
  declare sendUnsureAt: DateTime | null

  @column.dateTime()
  declare sendNotifiedAt: DateTime | null

  /** In Snoozed: when it comes back to the Inbox. */
  @column.dateTime()
  declare snoozedUntil: DateTime | null

  /** Part of a muted conversation: new replies skip the Inbox. */
  @column({ consume: Boolean })
  declare isMuted: boolean

  /** The List-Unsubscribe header, as sent. */
  @column()
  declare listUnsubscribe: string | null

  /** Whether the list takes a one-click unsubscribe (RFC 8058). */
  @column({ consume: Boolean })
  declare listUnsubscribePost: boolean

  /**
   * Encrypted for its owner's devices (MailSeal): what it's sealed with, and
   * its parts. The fields above that say what's in it are then empty, unless
   * it was opened. Null: kept as it is.
   */
  @column({ serializeAs: null })
  declare sealKey: string | null

  @column({ serializeAs: null })
  declare sealSalt: string | null

  @column({ serializeAs: null })
  declare sealedHead: string | null

  @column({ serializeAs: null })
  declare sealedText: string | null

  @column({ serializeAs: null })
  declare sealedBody: string | null

  /** In Scheduled: the keys to read it with when it goes out (MailSeal.hold). */
  @column({ serializeAs: null })
  declare releasedKeys: string | null

  @column.dateTime()
  declare date: DateTime

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  @hasMany(() => Attachment)
  declare attachments: HasMany<typeof Attachment>

  @manyToMany(() => Label, { pivotTable: 'mail_message_labels' })
  declare labels: ManyToMany<typeof Label>

  get from(): Address | null {
    return this.fromAddress ? { name: this.fromName ?? '', address: this.fromAddress } : null
  }

  get isDraft() {
    return this.folder === 'drafts'
  }
}
