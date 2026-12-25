import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * iPhones that fetch mail while the app is closed, each with a key that can
 * only read what the phone keeps ready (see MailDeviceService). Kept as a
 * hash, so a copy of the database can't be used to read anyone's mail feed.
 */
export default class extends BaseSchema {
  protected tableName = 'mail_devices'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table.integer('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE')
      // SHA-256 of the key, hex.
      table.string('key_hash', 64).notNullable().unique()
      // Moved on whenever the app is opened.
      table.timestamp('expires_at').notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
