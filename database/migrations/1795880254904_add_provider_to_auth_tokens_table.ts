import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * A social identity waiting for its email to be confirmed. Providers that
 * don't verify emails (Facebook, Microsoft) only create or link an account
 * once the email owner clicks the magic link; these columns carry the
 * identity to link when they do.
 */
export default class extends BaseSchema {
  protected tableName = 'auth_tokens'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.string('provider', 32).nullable()
      table.string('provider_user_id', 255).nullable()
      table.string('suggested_name', 255).nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('provider')
      table.dropColumn('provider_user_id')
      table.dropColumn('suggested_name')
    })
  }
}
