import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * The page the user was heading to when they asked for the link. Stored on
 * the token (not only in the session) so it still works when the email opens
 * the link in a different browser.
 */
export default class extends BaseSchema {
  protected tableName = 'auth_tokens'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.string('redirect_to', 2048).nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('redirect_to')
    })
  }
}
