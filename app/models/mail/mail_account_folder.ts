import { BaseModel, column } from '@adonisjs/lucid/orm'
import type { Folder } from '#shared/mail/folders'

/** Where one Chatter folder lives on an account's IMAP server, and how far it's synced. */
export default class MailAccountFolder extends BaseModel {
  static table = 'mail_account_folders'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare mailAccountId: number

  @column()
  declare folder: Folder

  @column()
  declare path: string

  @column({ consume: (value) => (value === null ? null : Number(value)) })
  declare uidValidity: number | null

  @column({ consume: (value) => (value === null ? null : Number(value)) })
  declare lastUid: number | null

  /** The lowest UID brought in: fetching older mail carries on below it (MailSyncService.backfill). */
  @column({ consume: (value) => (value === null ? null : Number(value)) })
  declare oldestUid: number | null

  /** Nothing older is left in the folder to bring in. */
  @column({ consume: Boolean })
  declare backfilled: boolean

  /** With folder "custom": the Chatter folder this IMAP folder is. */
  @column()
  declare customFolderId: number | null

  /** Deleted in Chatter: left alone on the server and by sync. */
  @column({ consume: Boolean })
  declare ignored: boolean
}
