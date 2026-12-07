import { BaseSchema } from '@adonisjs/lucid/schema'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'

/**
 * Phone-only accounts: signing up with a phone number makes an account with
 * no email.
 *
 * The browser salts the password with an identity (see
 * shared/e2ee/password.ts). Until now that was always the email. It's now
 * `password_id`: set once when the account is made (the email, or `tel:` and
 * the number) and never changed, so a number that changes later doesn't
 * break the password.
 *
 * SQLite can't change a column in place, so the table is rebuilt by hand.
 * Knex's own `.alter()` drops `users` with foreign keys on, and ON DELETE
 * CASCADE then deletes every message, key and linked account. Foreign keys
 * can only be switched off outside a transaction, hence
 * `disableTransactions`; the rebuild itself runs in one.
 */
export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    // MySQL can change columns in place.
    if (this.db.dialect.name === 'mysql') {
      this.schema.alterTable('users', (table) => {
        table.string('email', 254).nullable().alter()
        table.string('password_id', 254).nullable()
      })
      this.defer(async (db) => {
        await db.rawQuery('UPDATE `users` SET `password_id` = `email`')
        await db.rawQuery('ALTER TABLE `users` MODIFY `password_id` varchar(254) NOT NULL')
      })
      return
    }
    this.defer((db) =>
      rebuildUsers(db, {
        email: '`email` varchar(254) NULL',
        passwordId: ', `password_id` varchar(254) NOT NULL',
        copy: 'email',
      })
    )
  }

  async down() {
    if (this.db.dialect.name === 'mysql') {
      this.defer(async (db) => {
        await db.from('users').whereNull('email').delete()
        await db.rawQuery(
          'ALTER TABLE `users` MODIFY `email` varchar(254) NOT NULL, DROP COLUMN `password_id`'
        )
      })
      return
    }
    this.defer(async (db) => {
      await db.from('users').whereNull('email').delete()
      await rebuildUsers(db, { email: '`email` varchar(254) NOT NULL', passwordId: '', copy: null })
    })
  }
}

const COLUMNS =
  '`id`, `full_name`, `email`, `email_verified_at`, `created_at`, `updated_at`, ' +
  '`two_factor_secret`, `two_factor_recovery_codes`, `two_factor_last_step`, ' +
  '`two_factor_enabled_at`, `session_version`, `login_ed_pub`, `login_pq_pub`, ' +
  '`phone`, `two_factor_phone`'

async function rebuildUsers(
  db: QueryClientContract,
  options: { email: string; passwordId: string; copy: string | null }
) {
  await db.rawQuery('PRAGMA foreign_keys = OFF')
  try {
    await db.transaction(async (trx) => {
      await trx.rawQuery(
        'CREATE TABLE `users_rebuild` (' +
          '`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL, `full_name` varchar(255) NULL, ' +
          `${options.email}, ` +
          '`email_verified_at` datetime NULL, `created_at` datetime NOT NULL, ' +
          '`updated_at` datetime NULL, `two_factor_secret` text NULL, ' +
          '`two_factor_recovery_codes` text NULL, `two_factor_last_step` bigint NULL, ' +
          '`two_factor_enabled_at` datetime NULL, ' +
          "`session_version` integer NOT NULL DEFAULT '0', `login_ed_pub` varchar(64) NULL, " +
          '`login_pq_pub` text NULL, `phone` varchar(16) NULL, `two_factor_phone` varchar(16) NULL' +
          `${options.passwordId})`
      )
      const into = options.copy ? `${COLUMNS}, \`password_id\`` : COLUMNS
      const from = options.copy ? `${COLUMNS}, \`${options.copy}\`` : COLUMNS
      await trx.rawQuery(`INSERT INTO \`users_rebuild\` (${into}) SELECT ${from} FROM \`users\``)
      await trx.rawQuery('DROP TABLE `users`')
      await trx.rawQuery('ALTER TABLE `users_rebuild` RENAME TO `users`')
      await trx.rawQuery('CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`)')
      await trx.rawQuery('CREATE UNIQUE INDEX `users_phone_unique` ON `users` (`phone`)')

      const broken = await trx.rawQuery('PRAGMA foreign_key_check')
      if (broken.length) throw new Error('Rebuilding users broke foreign keys')
    })
  } finally {
    await db.rawQuery('PRAGMA foreign_keys = ON')
  }
}
