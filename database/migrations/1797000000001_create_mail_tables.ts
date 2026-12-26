import { BaseSchema } from '@adonisjs/lucid/schema'

type Table = Parameters<Parameters<BaseSchema['schema']['createTable']>[1]>[0]

/** The account a row belongs to; it goes when the account is deleted. */
function owner(table: Table) {
  table
    .integer('user_id')
    .unsigned()
    .notNullable()
    .references('id')
    .inTable('users')
    .onDelete('CASCADE')
}

/**
 * The Email tab: people's own mail accounts, and the mail this server keeps
 * for them. Unlike chats, it isn't end-to-end encrypted (mail never is on
 * its way, and the server fetches, files and searches it). Mail account
 * passwords are encrypted with APP_KEY. (Stored mail can be, for its owner's
 * devices, since 1797000000010.)
 */
export default class extends BaseSchema {
  async up() {
    // An address to send as (SMTP) and a mailbox to keep in step with (IMAP).
    this.schema.createTable('mail_accounts', (table) => {
      table.increments('id')
      owner(table)
      table.string('email_address', 254).nullable()
      table.string('display_name').nullable()
      table.text('signature').nullable()
      table.boolean('is_default').notNullable().defaultTo(false)

      table.string('imap_host').nullable()
      table.integer('imap_port').nullable()
      table.boolean('imap_secure').notNullable().defaultTo(true)
      table.string('imap_username').nullable()
      table.text('imap_password').nullable()
      table.timestamp('last_synced_at').nullable()
      table.string('last_sync_error', 500).nullable()

      table.string('smtp_host').nullable()
      table.integer('smtp_port').nullable()
      table.boolean('smtp_secure').notNullable().defaultTo(false)
      table.string('smtp_username').nullable()
      table.text('smtp_password').nullable()

      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.index(['user_id'])
    })

    // Folders of your own, beside Inbox, Archive and the rest.
    this.schema.createTable('mail_folders', (table) => {
      table.increments('id')
      owner(table)
      table.string('name', 200).notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.unique(['user_id', 'name'])
    })

    // Where each folder lives on an account's IMAP server, and how far it's synced.
    this.schema.createTable('mail_account_folders', (table) => {
      table.increments('id')
      table
        .integer('mail_account_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('mail_accounts')
        .onDelete('CASCADE')
      table.string('folder', 16).notNullable()
      table.string('path', 500).notNullable()
      table.bigInteger('uid_validity').nullable()
      table.bigInteger('last_uid').nullable()
      table
        .integer('custom_folder_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('mail_folders')
        .onDelete('SET NULL')
      // A folder you deleted here: the server keeps it, and sync leaves it alone.
      table.boolean('ignored').notNullable().defaultTo(false)
      table.unique(['mail_account_id', 'path'])
    })

    // Every message: received, sent and drafts, each in one folder.
    this.schema.createTable('mail_messages', (table) => {
      table.increments('id')
      owner(table)
      // inbox, drafts, sent, archive, junk, trash… (shared/mail/folders.ts).
      table.string('folder', 16).notNullable()
      // Where a message in Trash came from, for "Restore".
      table.string('previous_folder', 16).nullable()
      // With folder "custom": which of your folders it's in.
      table
        .integer('custom_folder_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('mail_folders')
        .onDelete('SET NULL')

      // RFC 5322 threading headers.
      table.string('message_id', 998).nullable()
      table.string('in_reply_to', 998).nullable()
      table.text('references').nullable()
      // Messages of one conversation share this (the first Message-ID of the thread).
      table.string('thread_key', 998).nullable()

      // Addresses are JSON lists of { name, address }.
      table.string('from_name').nullable()
      table.string('from_address', 254).nullable()
      table.text('to').notNullable()
      table.text('cc').notNullable()
      table.text('bcc').notNullable()
      table.text('reply_to').notNullable()

      table.string('subject', 998).notNullable().defaultTo('')
      table.text('text_body', 'longtext').notNullable()
      table.text('html_body', 'longtext').nullable()
      table.string('snippet', 300).notNullable().defaultTo('')

      table.boolean('is_read').notNullable().defaultTo(false)
      table.boolean('is_starred').notNullable().defaultTo(false)
      // shared/mail/flags.ts; null while not flagged.
      table.string('flag_color', 10).nullable()
      // A muted conversation: replies go straight to Archive.
      table.boolean('is_muted').notNullable().defaultTo(false)

      // composed or imap.
      table.string('source', 16).notNullable()
      table
        .integer('mail_account_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('mail_accounts')
        .onDelete('SET NULL')
      // Where it is on its account's server.
      table.string('imap_path', 500).nullable()
      table.bigInteger('imap_uid').nullable()
      table.integer('filtered_by_rule_id').unsigned().nullable()

      // Scheduled: when it goes out. Cleared the moment it starts sending.
      table.timestamp('send_at').nullable()
      // Why a scheduled send didn't go (it's back in Drafts).
      table.string('send_error', 500).nullable()
      // Snoozed: when it comes back to the Inbox.
      table.timestamp('snoozed_until').nullable()

      // The List-Unsubscribe header (RFC 2369) and whether it takes a one-click POST (RFC 8058).
      table.text('list_unsubscribe').nullable()
      table.boolean('list_unsubscribe_post').notNullable().defaultTo(false)
      // Your answer to a calendar invite: accepted, tentative or declined.
      table.string('invite_response', 10).nullable()

      // When it was sent (or received), or last saved for a draft.
      table.timestamp('date').notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()

      table.index(['user_id', 'folder', 'date'])
      table.index(['user_id', 'custom_folder_id'])
      table.index(['folder', 'send_at'])
      table.index(['folder', 'snoozed_until'])
    })

    // Long text columns: MySQL indexes only their start, SQLite the whole.
    this.defer(async (db) => {
      const part = db.dialect.name === 'mysql' ? '(191)' : ''
      await db.rawQuery(
        `create index mail_messages_message_id_index on mail_messages (user_id, message_id${part})`
      )
      await db.rawQuery(
        `create index mail_messages_thread_key_index on mail_messages (user_id, thread_key${part})`
      )
      await db.rawQuery(
        `create index mail_messages_imap_index on mail_messages (mail_account_id, imap_path${part}, imap_uid)`
      )
    })

    // Files on a message, kept in the database with it (25 MB each at most).
    this.schema.createTable('mail_attachments', (table) => {
      table.increments('id')
      table
        .integer('message_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('mail_messages')
        .onDelete('CASCADE')
        .index()
      table.string('filename').notNullable()
      table.string('content_type').notNullable()
      table.integer('size').unsigned().notNullable()
      // For pictures shown inside the message (cid: links).
      table.string('content_id').nullable()
      // LONGBLOB, not binary(25 MB): MySQL turns a sized binary into VARBINARY,
      // which tops out at 64 KB, and its plain BLOB does too. SQLite takes the
      // name as a BLOB.
      table.specificType('content', 'longblob').notNullable()
      table.timestamp('created_at').notNullable()
    })

    // Labels: a name and a color, on any message, whatever folder it's in.
    this.schema.createTable('mail_labels', (table) => {
      table.increments('id')
      owner(table)
      table.string('name', 60).notNullable()
      table.string('color', 10).notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.unique(['user_id', 'name'])
    })
    this.schema.createTable('mail_message_labels', (table) => {
      table
        .integer('message_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('mail_messages')
        .onDelete('CASCADE')
      table
        .integer('label_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('mail_labels')
        .onDelete('CASCADE')
      table.primary(['message_id', 'label_id'])
      table.index(['label_id'])
    })

    // Rules, run in order on new mail. Conditions and actions are JSON (shared/mail/rules.ts).
    this.schema.createTable('mail_rules', (table) => {
      table.increments('id')
      owner(table)
      table.string('name').notNullable()
      table.boolean('enabled').notNullable().defaultTo(true)
      table.integer('position').notNullable().defaultTo(0)
      // all: every condition must match; any: one is enough.
      table.string('match', 8).notNullable().defaultTo('all')
      table.text('conditions').notNullable()
      table.text('actions').notNullable()
      // Later rules don't run on a message this one matched.
      table.boolean('stop_processing').notNullable().defaultTo(false)
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.index(['user_id', 'position'])
    })

    // People you've written to or heard from, for suggestions in To, Cc and Bcc.
    this.schema.createTable('mail_contacts', (table) => {
      table.increments('id')
      owner(table)
      table.string('address', 254).notNullable()
      table.string('name').nullable()
      // Writing to someone counts more than hearing from them.
      table.integer('score').notNullable().defaultTo(0)
      table.timestamp('last_seen_at').notNullable()
      table.unique(['user_id', 'address'])
    })

    // Saved messages to start from.
    this.schema.createTable('mail_templates', (table) => {
      table.increments('id')
      owner(table)
      table.string('name', 100).notNullable()
      table.string('subject', 998).notNullable().defaultTo('')
      table.text('body', 'longtext').notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.index(['user_id'])
    })

    // Senders whose pictures from elsewhere are always shown.
    this.schema.createTable('mail_trusted_senders', (table) => {
      table.increments('id')
      owner(table)
      table.string('address', 254).notNullable()
      table.timestamp('created_at').notNullable()
      table.unique(['user_id', 'address'])
    })

    // The vacation auto-reply, one row per person who has set it.
    this.schema.createTable('mail_settings', (table) => {
      table
        .integer('user_id')
        .unsigned()
        .notNullable()
        .primary()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      table.boolean('vacation_enabled').notNullable().defaultTo(false)
      table.timestamp('vacation_starts_at').nullable()
      table.timestamp('vacation_ends_at').nullable()
      table.string('vacation_subject', 200).nullable()
      table.text('vacation_body').nullable()
      // Only people you've written to before get it.
      table.boolean('vacation_contacts_only').notNullable().defaultTo(false)
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })

    // Who got the auto-reply, so each sender gets it once every few days at most (RFC 3834).
    this.schema.createTable('mail_vacation_replies', (table) => {
      table.increments('id')
      owner(table)
      table.string('address', 254).notNullable()
      table.timestamp('sent_at').notNullable()
      table.unique(['user_id', 'address'])
    })
  }

  async down() {
    for (const table of [
      'mail_vacation_replies',
      'mail_settings',
      'mail_trusted_senders',
      'mail_templates',
      'mail_contacts',
      'mail_rules',
      'mail_message_labels',
      'mail_labels',
      'mail_attachments',
      'mail_messages',
      'mail_account_folders',
      'mail_folders',
      'mail_accounts',
    ]) {
      this.schema.dropTable(table)
    }
  }
}
