import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * A mailbox's previous send token, still accepted while a group moves to a
 * new board (see MailboxService.rekey). Cleared once everyone has the new one.
 *
 * Adding a column doesn't rebuild the table, so this is safe on SQLite.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('mailboxes', (table) => {
      table.string('old_send_hash').nullable()
    })
  }

  async down() {
    this.schema.alterTable('mailboxes', (table) => {
      table.dropColumn('old_send_hash')
    })
  }
}
