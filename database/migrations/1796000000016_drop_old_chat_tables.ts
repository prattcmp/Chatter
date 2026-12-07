import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * The old chat, where the server knew who was in which conversation.
 * Replaced by anonymous mailboxes; its data was test data.
 */
export default class extends BaseSchema {
  async up() {
    for (const table of [
      'e2ee_history_items',
      'e2ee_envelopes',
      'name_reveals',
      'messages',
      'conversation_participants',
      'conversations',
    ]) {
      this.schema.dropTableIfExists(table)
    }
  }

  /** Their contents are gone. Empty ones let the earlier migrations roll back. */
  async down() {
    for (const name of ['conversations', 'messages', 'name_reveals']) {
      this.schema.createTable(name, (table) => {
        table.increments('id').notNullable()
      })
    }
    this.schema.createTable('conversation_participants', (table) => {
      table.increments('id').notNullable()
      table.string('address', 254).notNullable()
    })
  }
}
