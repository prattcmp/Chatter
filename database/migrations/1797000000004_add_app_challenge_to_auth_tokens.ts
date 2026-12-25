import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * A sign-in link asked for from the desktop app opens in the browser. The
 * app's challenge (the SHA-256 of a verifier it keeps) is stored with the
 * link, so using it there can also hand the sign-in to the app (see
 * AppSignInService). Adding a column doesn't rebuild the table on SQLite.
 */
export default class extends BaseSchema {
  protected tableName = 'auth_tokens'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.string('app_challenge', 43).nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('app_challenge')
    })
  }
}
