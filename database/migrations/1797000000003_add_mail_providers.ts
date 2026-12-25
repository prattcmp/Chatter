import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Mail accounts that don't sign in with a password:
 *
 * - Gmail and Microsoft 365 connect with OAuth (XOAUTH2 over IMAP/SMTP);
 *   the refresh token is kept encrypted with APP_KEY, like passwords are.
 * - Proton Mail goes through the bridge built into this server
 *   (proton/): `proton_accounts` keeps each account's Proton session, key
 *   passphrase and sync state; the mail account logs in to the bridge with
 *   its bridge password.
 *
 * Only columns are added to mail_accounts (ADD COLUMN), so SQLite doesn't
 * rebuild the table and its folders and messages stay put.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('mail_accounts', (table) => {
      // imap (host and password), google, microsoft or proton.
      table.string('provider', 20).notNullable().defaultTo('imap')
      table.text('oauth_refresh_token').nullable()
      table.text('oauth_access_token').nullable()
      table.timestamp('oauth_expires_at').nullable()
      table.integer('proton_account_id').unsigned().nullable()
    })

    this.schema.createTable('proton_accounts', (table) => {
      table.increments('id')
      table
        .integer('user_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      table.string('email', 254).notNullable()
      // The Proton session and key passphrase (JSON, encrypted with APP_KEY).
      table.text('secrets').notNullable()
      // Encrypted too: mail apps log in to the bridge with it.
      table.text('bridge_password').notNullable()
      // What's in each mailbox, with the UIDs given out (JSON).
      table.text('state', 'longtext').notNullable()
      // Proton ended the session: the account needs signing in again.
      table.boolean('signed_out').notNullable().defaultTo(false)
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.index(['user_id'])
    })
  }

  /**
   * As the other migrations do. On SQLite dropping columns rebuilds the
   * table, which takes mail_account_folders with it (ON DELETE CASCADE):
   * only roll this back on a database you can lose.
   */
  async down() {
    this.schema.dropTable('proton_accounts')
    this.schema.alterTable('mail_accounts', (table) => {
      table.dropColumn('provider')
      table.dropColumn('oauth_refresh_token')
      table.dropColumn('oauth_access_token')
      table.dropColumn('oauth_expires_at')
      table.dropColumn('proton_account_id')
    })
  }
}
