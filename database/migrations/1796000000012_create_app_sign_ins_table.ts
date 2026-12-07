import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Social sign-ins started from the iOS app. The OAuth flow runs in the
 * system's sign-in sheet, which has its own cookies, so its result is parked
 * here and picked up by the app's WebView with a single-use token plus a
 * verifier that never left the WebView (see AppSignInService).
 */
export default class extends BaseSchema {
  protected tableName = 'app_sign_ins'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()
      // SHA-256 of the token in the callback URL.
      table.string('token_hash', 64).notNullable().unique()
      // base64url SHA-256 of the WebView's verifier.
      table.string('challenge', 43).notNullable()
      // 'sign_in', 'check_email' or 'failed'.
      table.string('outcome', 16).notNullable()
      table.integer('user_id').unsigned().nullable().references('users.id').onDelete('CASCADE')
      table.string('suggested_name', 255).nullable()
      table.string('email', 254).nullable()
      table.string('message', 255).nullable()
      table.timestamp('expires_at').notNullable()
      table.timestamp('created_at').notNullable()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
