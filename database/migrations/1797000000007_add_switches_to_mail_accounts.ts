import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Two switches for each mailbox, both on as they were before there was a
 * choice: whether its mail is in the unified Inbox, and whether new mail in
 * it shows a notification.
 */
export default class extends BaseSchema {
  protected tableName = 'mail_accounts'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.boolean('in_unified_inbox').notNullable().defaultTo(true)
      table.boolean('notify').notNullable().defaultTo(true)
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('in_unified_inbox')
      table.dropColumn('notify')
    })
  }
}
