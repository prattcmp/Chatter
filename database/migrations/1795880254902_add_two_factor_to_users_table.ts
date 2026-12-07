import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Optional authenticator-app (TOTP) two-factor authentication.
 */
export default class extends BaseSchema {
  protected tableName = 'users'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      // Encrypted with APP_KEY; never stored in plain text.
      table.text('two_factor_secret').nullable()
      // JSON array of SHA-256 hashes of the unused recovery codes.
      table.text('two_factor_recovery_codes').nullable()
      // Last accepted TOTP time step, so a code can't be replayed.
      table.bigInteger('two_factor_last_step').nullable()
      table.timestamp('two_factor_enabled_at').nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('two_factor_secret')
      table.dropColumn('two_factor_recovery_codes')
      table.dropColumn('two_factor_last_step')
      table.dropColumn('two_factor_enabled_at')
    })
  }
}
