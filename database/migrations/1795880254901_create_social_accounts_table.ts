import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Links a user to an identity at a social provider (Google, Microsoft,
 * Facebook). A user can have several.
 */
export default class extends BaseSchema {
  protected tableName = 'social_accounts'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      table.integer('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE')
      table.string('provider', 32).notNullable()
      table.string('provider_user_id', 255).notNullable()
      table.unique(['provider', 'provider_user_id'])

      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
