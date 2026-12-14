import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * A secret each browser gets when it registers its encryption device, so it
 * can prove it's that device when it revokes itself. The device id alone
 * isn't proof: any signed-in session can list the ids.
 *
 * Adding a column doesn't rebuild the table, so this is safe on SQLite.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('e2ee_devices', (table) => {
      // SHA-256 of the token, hex. Null for devices registered before this.
      table.string('revoke_token_hash', 64).nullable()
    })
  }

  async down() {
    this.schema.alterTable('e2ee_devices', (table) => {
      table.dropColumn('revoke_token_hash')
    })
  }
}
