import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Phone numbers: on accounts (only once proven by a texted code), and as a
 * way to address someone in a chat.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('users', (table) => {
      // E.164. Only verified numbers are stored; a number verified again on
      // another account moves there (numbers get reassigned).
      table.string('phone', 16).nullable().unique()
    })

    // A participant is an email or a phone number (E.164) as typed by
    // whoever added them.
    this.schema.alterTable('conversation_participants', (table) => {
      table.renameColumn('email', 'address')
    })
  }

  async down() {
    this.schema.alterTable('conversation_participants', (table) => {
      table.renameColumn('address', 'email')
    })
    this.schema.alterTable('users', (table) => {
      table.dropUnique(['phone'])
      table.dropColumn('phone')
    })
  }
}
