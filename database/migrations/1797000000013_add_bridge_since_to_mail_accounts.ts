import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * When a Proton Mail account was signed in to in Proton Mail Bridge. Bridge
 * brings in the whole mailbox for hours after that, and what's from before it
 * is no new mail (MailSyncService).
 */
export default class extends BaseSchema {
  protected tableName = 'mail_accounts'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dateTime('bridge_since').nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => table.dropColumn('bridge_since'))
  }
}
