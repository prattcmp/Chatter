import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * iOS devices to notify about new messages. Notifications carry no sender
 * or content (see PushService), only that something arrived.
 */
export default class extends BaseSchema {
  protected tableName = 'push_registrations'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table.integer('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE')
      // APNs device token (hex).
      table.string('apns_token', 200).notNullable().unique()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
