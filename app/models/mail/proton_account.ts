import { DateTime } from 'luxon'
import encryption from '@adonisjs/core/services/encryption'
import { BaseModel, column } from '@adonisjs/lucid/orm'
import type { AccountSecrets, AccountState } from '#proton/account'

const encrypted = <T>() => ({
  prepare: (value: T) => encryption.encrypt(JSON.stringify(value), undefined, 'proton'),
  consume: (value: string) =>
    JSON.parse(encryption.decrypt<string>(value, 'proton') ?? 'null') as T,
})

/**
 * A Proton account behind the bridge built into this server (see
 * services/mail/proton_bridge_service.ts). Keeps Proton's session and the
 * key passphrase (never the account's passwords), the password mail apps
 * use with the bridge, and what's in each mailbox.
 */
export default class ProtonAccount extends BaseModel {
  static table = 'proton_accounts'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare userId: number

  @column()
  declare email: string

  @column({ serializeAs: null, ...encrypted<AccountSecrets>() })
  declare secrets: AccountSecrets

  @column({ serializeAs: null, ...encrypted<string>() })
  declare bridgePassword: string

  @column({
    serializeAs: null,
    prepare: (value: AccountState) => JSON.stringify(value),
    consume: (value: string) => JSON.parse(value) as AccountState,
  })
  declare state: AccountState

  @column({ consume: Boolean })
  declare signedOut: boolean

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
