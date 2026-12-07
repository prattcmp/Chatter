import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Single-use magic-link tokens. Only a SHA-256 hash of the token is
 * stored, so a database leak does not expose working links.
 */
export default class extends BaseSchema {
  protected tableName = 'auth_tokens'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table.string('email', 254).notNullable().index()
      table.integer('user_id').unsigned().nullable().references('users.id').onDelete('CASCADE')
      table.string('purpose', 16).notNullable()
      table.string('token_hash', 64).notNullable().unique()
      table.timestamp('expires_at').notNullable()
      table.timestamp('used_at').nullable()
      table.timestamp('created_at').notNullable()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
