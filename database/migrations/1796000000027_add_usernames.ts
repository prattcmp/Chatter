import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Optional usernames, so people can start a chat with someone by `@name`
 * (see shared/username.ts and UsernameService). Never used to sign in.
 *
 * Stored in lowercase, so the unique index makes them unique however
 * they're typed. Accounts without one leave it null, which the index allows
 * any number of times on SQLite and MySQL alike.
 *
 * `username_holds` keeps a username someone let go (by changing it,
 * removing it or deleting the account) out of anyone else's hands for 30
 * days: the time other people's apps keep looking it up for chats they
 * started. Only its last owner can take it back meanwhile; after a deleted
 * account, nobody can. A hold is deleted once it runs out.
 *
 * Adding a column and an index doesn't rebuild the table, so this is safe
 * on SQLite.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('users', (table) => {
      table.string('username', 24).nullable().unique()
    })
    this.schema.createTable('username_holds', (table) => {
      table.string('username', 24).primary()
      table.integer('user_id').unsigned().nullable().references('users.id').onDelete('SET NULL')
      table.timestamp('released_until').notNullable()
    })
  }

  async down() {
    this.schema.dropTable('username_holds')
    this.schema.alterTable('users', (table) => {
      table.dropUnique(['username'])
      table.dropColumn('username')
    })
  }
}
