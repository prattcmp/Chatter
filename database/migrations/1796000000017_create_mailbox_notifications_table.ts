import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Which phone to notify about a mailbox's messages. A row exists only while
 * its owner has notifications on for that chat: it links the chat to their
 * phone, and so to their account. Signing out, or the phone's registration
 * going away for any other reason, deletes it.
 */
export default class extends BaseSchema {
  protected tableName = 'mailbox_notifications'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.string('mailbox_id', 22).primary().references('mailboxes.id').onDelete('CASCADE')
      table
        .integer('registration_id')
        .unsigned()
        .notNullable()
        .references('push_registrations.id')
        .onDelete('CASCADE')
        .index()
      table.string('ring_key', 43).notNullable()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
