import { DateTime } from 'luxon'
import encryption from '@adonisjs/core/services/encryption'
import { BaseModel, column } from '@adonisjs/lucid/orm'

/** Encrypted with APP_KEY, and only decrypted to connect. */
const secret = {
  prepare: (value: Access | null) =>
    value ? encryption.encrypt(JSON.stringify(value), undefined, 'mail') : null,
  consume: (value: string | null) => {
    const text = value && encryption.decrypt<string>(value, 'mail')
    return text ? (JSON.parse(text) as Access) : null
  },
}

type Server = { host: string; port: number; secure: boolean; user: string; password: string }
export type Access = { incoming: Server; outgoing: Server }

/** A vacation reply for a Private mailbox, while it lasts. See MailResponders. */
export default class MailResponder extends BaseModel {
  static table = 'mail_responders'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare userId: number

  @column()
  declare address: string

  /** Who the replies are from. */
  @column()
  declare name: string | null

  /** The mailbox's sign-in. It goes with the row, when the vacation ends. */
  @column({ serializeAs: null, ...secret })
  declare access: Access | null

  @column()
  declare subject: string | null

  @column()
  declare body: string

  @column.dateTime()
  declare startsAt: DateTime

  @column.dateTime()
  declare endsAt: DateTime

  /** How far its Inbox was looked at. */
  @column({ consume: (value) => (value === null ? null : Number(value)) })
  declare uidValidity: number | null

  @column({ consume: (value) => (value === null ? null : Number(value)) })
  declare lastUid: number | null

  @column.dateTime()
  declare checkedAt: DateTime | null

  /** Why it can't answer just now. */
  @column()
  declare problem: string | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
