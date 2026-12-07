import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * "Stay signed in" tokens for the session guard. Only the iOS app gets one
 * (see SessionVersionService.login), so a phone doesn't sign out every time
 * the 2-hour session runs out. Only a hash of each token is stored.
 */
export default class extends BaseSchema {
  protected tableName = 'remember_me_tokens'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table
        .integer('tokenable_id')
        .notNullable()
        .unsigned()
        .references('users.id')
        .onDelete('CASCADE')
      table.string('hash').notNullable().unique()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()
      table.timestamp('expires_at').notNullable()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
