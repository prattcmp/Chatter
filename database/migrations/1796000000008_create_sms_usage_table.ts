import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Texts sent, to keep within a monthly budget (see SmsService). No phone numbers: only where and how much.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('sms_usage', (table) => {
      table.increments('id').notNullable()
      table.string('country', 2).notNullable()
      // 'code' (adding a number) or 'invite'.
      table.string('purpose', 16).notNullable()
      // Budget units (segments × the country's cost).
      table.integer('units').notNullable()
      table.timestamp('sent_at').notNullable().index()
    })
  }

  async down() {
    this.schema.dropTable('sms_usage')
  }
}
