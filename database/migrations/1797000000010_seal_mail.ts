import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Mail this server keeps but can't read (shared/e2ee/mail.ts):
 *
 * - mail_keys: the public half of each person's mail key pair. Once there's
 *   one, everything filed for them is sealed to it (MailSeal), and what was
 *   here before is sealed in the background (`sealed_at`: all of it is).
 * - On messages, what a sealed one is sealed with and its parts. The columns
 *   that held them are then empty; message_id and thread_key hold keyed
 *   hashes, for telling duplicates and conversations.
 * - released_keys: the keys to a message that's waiting to be sent, given by
 *   the app that scheduled it, encrypted with APP_KEY and gone once it's sent
 *   or called back.
 *
 * This migration seals nothing by itself: each person turns it on in the app.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('mail_keys', (table) => {
      table
        .integer('user_id')
        .unsigned()
        .notNullable()
        .primary()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      table.string('key_id', 32).notNullable()
      // { x, pq } (JSON): X25519 and ML-KEM-1024 public keys.
      table.text('public_key').notNullable()
      table.timestamp('sealed_at').nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })
    this.schema.alterTable('mail_messages', (table) => {
      table.text('seal_key').nullable()
      table.string('seal_salt', 32).nullable()
      table.text('sealed_head', 'longtext').nullable()
      table.text('sealed_text', 'longtext').nullable()
      table.text('sealed_body', 'longtext').nullable()
      table.text('released_keys').nullable()
    })
    this.schema.alterTable('mail_attachments', (table) => {
      table.text('seal_key').nullable()
      table.string('seal_salt', 32).nullable()
      table.text('sealed_meta').nullable()
    })
  }

  /** Sealed mail can't be put back: only its owner's devices can read it. */
  async down() {
    this.schema.alterTable('mail_attachments', (table) => {
      table.dropColumns('seal_key', 'seal_salt', 'sealed_meta')
    })
    this.schema.alterTable('mail_messages', (table) => {
      table.dropColumns(
        'seal_key',
        'seal_salt',
        'sealed_head',
        'sealed_text',
        'sealed_body',
        'released_keys'
      )
    })
    this.schema.dropTable('mail_keys')
  }
}
