import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Who can reach you with a new chat: 'open' shows requests with their
 * messages, 'ask' shows only who it's from until you accept, 'block' turns
 * them all away (except allowlisted senders, checked in the browser).
 *
 * Adding a column doesn't rebuild the table, so this is safe on SQLite
 * (unlike `.alter()`, which would cascade deletes to child tables).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('users', (table) => {
      table.string('message_requests', 8).notNullable().defaultTo('open')
    })
  }

  async down() {
    this.schema.alterTable('users', (table) => {
      table.dropColumn('message_requests')
    })
  }
}
