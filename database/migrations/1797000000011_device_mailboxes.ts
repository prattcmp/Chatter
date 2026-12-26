import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Mailboxes that their owner's own devices fetch, and this server doesn't
 * (CourierService): it has no sign-in for them, and never sees their mail
 * except sealed.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('mail_accounts', (table) => {
      // "server" or "devices".
      table.string('fetched_by', 8).notNullable().defaultTo('server')
      // Which device has it now (mail_devices), and until when unless it's heard from again.
      table.integer('courier_id').unsigned().nullable()
      table.timestamp('courier_until').nullable()
    })

    // Changes made here that a device has still to make on the mail server.
    this.schema.createTable('mail_changes', (table) => {
      table.increments('id')
      table
        .integer('mail_account_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('mail_accounts')
        .onDelete('CASCADE')
      // Read, flagged or moved: the message says what it is now. Null: it's deleted.
      table
        .integer('message_id')
        .unsigned()
        .nullable()
        .unique()
        .references('id')
        .inTable('mail_messages')
        .onDelete('CASCADE')
      table.boolean('moved').notNullable().defaultTo(false)
      // Goes up with every change, so one made while a device is at it isn't lost.
      table.integer('version').unsigned().notNullable().defaultTo(1)
      table.string('imap_path', 500).notNullable()
      table.bigInteger('imap_uid').notNullable()
      table.timestamp('created_at').notNullable()
    })
  }

  async down() {
    this.schema.dropTable('mail_changes')
    this.schema.alterTable('mail_accounts', (table) => {
      table.dropColumns('fetched_by', 'courier_id', 'courier_until')
    })
  }
}
