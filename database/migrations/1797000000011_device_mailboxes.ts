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
      // Always on only until then (its vacation reply): its sign-in goes again after.
      table.timestamp('private_again_at').nullable()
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
      // Null while no device has said where it is: the website brought it in (it knows no UIDs).
      table.string('imap_path', 500).nullable()
      table.bigInteger('imap_uid').nullable()
      table.timestamp('created_at').notNullable()
    })

    // The website open in a browser, for an hour or two. Not a phone that's always there.
    this.schema.alterTable('mail_devices', (table) => {
      table.boolean('website').notNullable().defaultTo(false)
    })

    // Scheduled mail that one of its owner's devices sends (SealedOutbox).
    this.schema.alterTable('mail_messages', (table) => {
      // "devices", or null: this server sends it.
      table.string('send_by', 8).nullable()
      // The one attempt that may send it. Never handed to another by itself.
      table.string('send_claim', 64).nullable()
      table.timestamp('send_claimed_at').nullable()
      // Nobody can tell whether it went: its owner is asked.
      table.timestamp('send_unsure_at').nullable()
      // Its owner's phones were told that it's waiting for them.
      table.timestamp('send_notified_at').nullable()
      // New mail's rules that ask the local AI (their ids, JSON), until the desktop app has.
      table.text('rules_waiting').nullable()
    })
  }

  async down() {
    this.schema.alterTable('mail_messages', (table) => {
      table.dropColumns('send_by', 'send_claim', 'send_claimed_at', 'send_unsure_at')
      table.dropColumns('send_notified_at', 'rules_waiting')
    })
    this.schema.alterTable('mail_devices', (table) => table.dropColumn('website'))
    this.schema.dropTable('mail_changes')
    this.schema.alterTable('mail_accounts', (table) => {
      table.dropColumns('fetched_by', 'courier_id', 'courier_until', 'private_again_at')
    })
  }
}
