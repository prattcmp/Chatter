import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Passwords never reach the server anymore. The browser derives a hybrid
 * Ed25519 + ML-DSA-87 login key pair from the password (Argon2id, see
 * shared/e2ee/password.ts) and the server stores only the public key; every
 * password check is a signature over a single-use nonce.
 *
 * Pre-release reset: a scrypt hash can't be turned into a public key, so
 * existing passwords are dropped. Those users sign in with an emailed link
 * and set a password again.
 */
export default class extends BaseSchema {
  protected tableName = 'users'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('password')
    })
    this.schema.alterTable(this.tableName, (table) => {
      // Ed25519 public key (base64url).
      table.string('login_ed_pub', 64).nullable()
      // ML-DSA-87 public key (base64url, 3456 chars).
      table.text('login_pq_pub').nullable()
    })
    // Old 'password'-kind unlock methods can't exist yet, but be safe.
    this.defer(async (db) => {
      await db.from('e2ee_unlock_methods').where('kind', 'password').delete()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('login_ed_pub')
      table.dropColumn('login_pq_pub')
    })
    this.schema.alterTable(this.tableName, (table) => {
      table.string('password').nullable()
    })
  }
}
