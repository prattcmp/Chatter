import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Proton Mail accounts in the Proton Mail Bridge that runs on this server:
 * which one in Bridge a mail account is (services/mail/proton_mail/). Each
 * belongs to one person here, and the database makes sure of it.
 */
export default class extends BaseSchema {
  protected tableName = 'mail_accounts'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.string('bridge_user_id', 255).nullable()
      table.unique(['bridge_user_id'], { indexName: 'mail_accounts_bridge_user_unique' })
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropUnique(['bridge_user_id'], 'mail_accounts_bridge_user_unique')
      table.dropColumn('bridge_user_id')
    })
  }
}
