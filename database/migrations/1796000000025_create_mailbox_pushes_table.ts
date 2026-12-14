import { BaseSchema } from '@adonisjs/lucid/schema'
import { pushTokenKey, sealPushToken } from '#services/push_link'

/**
 * Which phone to notify about a mailbox's messages, as before, but no
 * longer by its account's push registration (M-B): by a keyed hash of the
 * phone's APNs token and the token encrypted (see app/services/push_link.ts).
 * Rows move over from `mailbox_notifications`, which goes.
 */
export default class extends BaseSchema {
  protected tableName = 'mailbox_pushes'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.string('mailbox_id', 22).primary().references('mailboxes.id').onDelete('CASCADE')
      table.string('token_key', 64).notNullable().index()
      table.text('token_sealed').notNullable()
      table.string('ring_key', 43).notNullable()
    })
    this.defer(async (db) => {
      const rows = await db
        .from('mailbox_notifications')
        .join(
          'push_registrations',
          'push_registrations.id',
          'mailbox_notifications.registration_id'
        )
        .select('mailbox_notifications.mailbox_id', 'mailbox_notifications.ring_key', 'apns_token')
      for (const row of rows) {
        await db.table(this.tableName).insert({
          mailbox_id: row.mailbox_id,
          token_key: pushTokenKey(row.apns_token),
          token_sealed: sealPushToken(row.apns_token),
          ring_key: row.ring_key,
        })
      }
    })
    this.schema.dropTable('mailbox_notifications')
  }

  async down() {
    this.schema.createTable('mailbox_notifications', (table) => {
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
    this.schema.dropTable(this.tableName)
  }
}
