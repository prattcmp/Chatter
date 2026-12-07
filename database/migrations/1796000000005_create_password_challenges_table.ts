import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * One row per outstanding password challenge (see PasswordAuthService).
 * The nonce is also kept in the session, but the session can live in a
 * cookie the client controls; deleting this row on use is what makes a
 * nonce single-use whatever the session store.
 */
export default class extends BaseSchema {
  protected tableName = 'password_challenges'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      // SHA-256 of the nonce (base64url): a database leak can't be replayed.
      table.string('nonce_hash', 64).notNullable().unique()
      table.string('purpose', 16).notNullable()
      table.timestamp('expires_at').notNullable()
      table.index(['expires_at'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
