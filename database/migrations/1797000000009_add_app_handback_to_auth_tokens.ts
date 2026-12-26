import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * A sign-in link asked for from a desktop app that chatter:// links can't
 * reach (one run from the repository on a Mac): the port on 127.0.0.1 where
 * that app takes the sign-in back (see handbackPort in AppSignInService).
 */
export default class extends BaseSchema {
  protected tableName = 'auth_tokens'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.integer('app_handback').unsigned().nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('app_handback')
    })
  }
}
