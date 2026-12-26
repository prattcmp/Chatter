import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Mail fetched newest-first in batches, back through each folder's history
 * (MailSyncService.backfill):
 *
 * - mail_accounts.keep_count: how many messages Chatter keeps for the
 *   account, across its folders (null: all, still within the synced-mail cap).
 * - mail_account_folders.oldest_uid: the lowest UID brought in from the
 *   folder, where fetching older mail carries on from.
 * - mail_account_folders.backfilled: nothing older is left in the folder.
 *
 * Folders synced before start from the oldest message already here.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('mail_accounts', (table) => {
      table.integer('keep_count').unsigned().nullable().defaultTo(1000)
    })
    this.schema.alterTable('mail_account_folders', (table) => {
      table.integer('oldest_uid').unsigned().nullable()
      table.boolean('backfilled').notNullable().defaultTo(false)
    })
    this.defer(async (db) => {
      await db.rawQuery(
        `update mail_account_folders set oldest_uid = coalesce(
           (select min(imap_uid) from mail_messages
             where mail_messages.mail_account_id = mail_account_folders.mail_account_id
               and mail_messages.imap_path = mail_account_folders.path),
           last_uid + 1)
         where last_uid is not null`
      )
    })
  }

  async down() {
    this.schema.alterTable('mail_account_folders', (table) => {
      table.dropColumn('backfilled')
      table.dropColumn('oldest_uid')
    })
    this.schema.alterTable('mail_accounts', (table) => {
      table.dropColumn('keep_count')
    })
  }
}
