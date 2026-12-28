import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * A vacation reply of one Always on mailbox's own. While it's on, it's that
 * mailbox's reply instead of the one for all of them (mail_settings).
 */
export default class extends BaseSchema {
  protected tableName = 'mail_account_vacations'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table
        .integer('mail_account_id')
        .unsigned()
        .notNullable()
        .unique()
        .references('mail_accounts.id')
        .onDelete('CASCADE')
      table.boolean('enabled').notNullable().defaultTo(false)
      table.timestamp('starts_at').nullable()
      table.timestamp('ends_at').nullable()
      table.string('subject', 200).nullable()
      table.text('body').nullable()
      table.boolean('contacts_only').notNullable().defaultTo(false)
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
