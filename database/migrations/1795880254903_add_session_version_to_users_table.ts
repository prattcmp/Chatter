import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * A counter that signs out other sessions: each session remembers the value
 * it was created with, and bumping it (password or 2FA change) makes every
 * other session stale. See SessionVersionService.
 */
export default class extends BaseSchema {
  protected tableName = 'users'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.integer('session_version').notNullable().defaultTo(0)
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('session_version')
    })
  }
}
