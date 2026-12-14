import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * When another account last registered one of this account's phones for
 * notifications, which turns them off for this one there. Cleared once the
 * account is told, at its next sign-in.
 *
 * Adding a column doesn't rebuild the table, so this is safe on SQLite.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('users', (table) => {
      table.timestamp('push_taken_at').nullable()
    })
  }

  async down() {
    this.schema.alterTable('users', (table) => {
      table.dropColumn('push_taken_at')
    })
  }
}
