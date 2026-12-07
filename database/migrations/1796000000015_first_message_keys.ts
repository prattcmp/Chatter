import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Protects first messages (see EPOCHS in shared/e2ee/keys.ts).
 *
 * Browsers now upload two years of invitation keys that take turns, so
 * every browser has to register again: people unlock their keys once more.
 * Mailboxes get real one-time keys.
 */
export default class extends BaseSchema {
  async up() {
    this.defer(async (db) => {
      await db.from('e2ee_devices').delete()
      await db.from('e2ee_decoy_bundles').delete()
    })
    this.schema.alterTable('e2ee_devices', (table) => {
      // The first epoch its invitation keys cover.
      table.integer('epoch').notNullable().defaultTo(0)
    })
    this.schema.alterTable('e2ee_decoy_bundles', (table) => {
      table.integer('epoch').notNullable().defaultTo(0)
    })

    // One row per browser now: its whole upload.
    this.schema.dropTable('e2ee_one_time_prekeys')
    this.schema.dropTable('e2ee_prekey_batches')
    this.schema.createTable('e2ee_prekey_batches', (table) => {
      table
        .integer('device_id')
        .unsigned()
        .primary()
        .references('e2ee_devices.id')
        .onDelete('CASCADE')
      table.text('upload', 'mediumtext').notNullable()
    })

    /** Deleted when handed out. */
    this.schema.createTable('mailbox_prekeys', (table) => {
      table.increments('id').notNullable()
      table
        .string('mailbox_id', 22)
        .notNullable()
        .references('mailboxes.id')
        .onDelete('CASCADE')
        .index()
      table.text('batch', 'mediumtext').notNullable()
      table.text('body', 'mediumtext').notNullable()
    })
  }

  async down() {
    this.schema.dropTable('mailbox_prekeys')
    this.schema.alterTable('e2ee_decoy_bundles', (table) => table.dropColumn('epoch'))
    this.schema.alterTable('e2ee_devices', (table) => table.dropColumn('epoch'))
  }
}
