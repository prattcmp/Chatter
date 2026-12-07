import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Anonymous chat (see app/middleware/anonymous_gateway_middleware.ts).
 *
 * Nothing here may ever reference a user, except who an invitation is for
 * and how many passes an account took today. Ids and tokens are random and
 * made by browsers; tokens are stored hashed. There are no creation times,
 * only coarse expiration dates (YYYY-MM-DD), so rows can't be matched to
 * sign-ins by when they appeared.
 */
export default class extends BaseSchema {
  async up() {
    /** One browser in one chat. */
    this.schema.createTable('mailboxes', (table) => {
      table.string('id', 22).primary()
      table.string('read_hash', 43).notNullable()
      table.string('send_hash', 43).notNullable()
      table.text('bundle', 'mediumtext').notNullable()
      table.string('expires_on', 10).notNullable().index()
    })

    this.schema.createTable('mailbox_messages', (table) => {
      table.increments('id').notNullable()
      table.string('mailbox_id', 22).notNullable().references('mailboxes.id').onDelete('CASCADE')
      // Chosen by the sender, so a retry isn't delivered twice.
      table.string('ref', 22).notNullable()
      table.text('body', 'mediumtext').notNullable()
      table.string('expires_on', 10).notNullable().index()
      table.unique(['mailbox_id', 'ref'])
    })

    /** Append-only, encrypted: where a chat's members list their mailboxes. */
    this.schema.createTable('chat_boards', (table) => {
      table.string('id', 22).primary()
      table.string('token_hash', 43).notNullable()
      table.string('expires_on', 10).notNullable().index()
    })

    this.schema.createTable('chat_board_entries', (table) => {
      table.increments('id').notNullable()
      table.string('board_id', 22).notNullable().references('chat_boards.id').onDelete('CASCADE')
      table.string('ref', 22).notNullable()
      table.text('body', 'mediumtext').notNullable()
      table.unique(['board_id', 'ref'])
    })

    /** Someone's encrypted chat list, keys, contacts and history. */
    this.schema.createTable('vaults', (table) => {
      table.string('id', 22).primary()
      table.string('token_hash', 43).notNullable()
      // Counts writes, so browsers can ask for what changed.
      table.integer('seq').notNullable().defaultTo(0)
      table.integer('bytes').notNullable().defaultTo(0)
      table.string('expires_on', 10).notNullable().index()
    })

    this.schema.createTable('vault_items', (table) => {
      table.string('vault_id', 22).notNullable().references('vaults.id').onDelete('CASCADE')
      table.string('key', 43).notNullable()
      table.integer('seq').notNullable()
      table.text('body', 'mediumtext').notNullable()
      table.primary(['vault_id', 'key'])
      table.index(['vault_id', 'seq'])
    })

    /** Blind-signing keys. Passes outlive the key's signing period. */
    this.schema.createTable('pass_keys', (table) => {
      table.string('id', 22).primary()
      table.text('public_key', 'mediumtext').notNullable()
      // Encrypted with APP_KEY.
      table.text('private_key', 'mediumtext').notNullable()
      table.string('signs_until', 10).notNullable()
      table.string('expires_on', 10).notNullable().index()
    })

    this.schema.createTable('spent_passes', (table) => {
      table.string('hash', 43).primary()
      table.string('expires_on', 10).notNullable().index()
    })

    /** Passes handed to an account today: a count, never which ones. */
    this.schema.createTable('pass_allowances', (table) => {
      table.integer('user_id').unsigned().primary().references('users.id').onDelete('CASCADE')
      table.string('day', 10).notNullable()
      table.integer('issued').notNullable()
    })

    /**
     * Encrypted invitations waiting for an account's browser. A null device
     * is a decoy's: stored the same way, so the work done doesn't show
     * whether the address has an account.
     */
    this.schema.createTable('chat_invitations', (table) => {
      table.increments('id').notNullable()
      table
        .integer('recipient_device_id')
        .unsigned()
        .nullable()
        .references('e2ee_devices.id')
        .onDelete('CASCADE')
      table.string('ref', 22).notNullable()
      table.string('device_public_id', 32).notNullable()
      table.text('body', 'mediumtext').notNullable()
      table.string('expires_on', 10).notNullable().index()
      table.unique(['ref', 'device_public_id'])
      table.index(['recipient_device_id', 'id'])
    })
  }

  async down() {
    for (const table of [
      'chat_invitations',
      'pass_allowances',
      'spent_passes',
      'pass_keys',
      'vault_items',
      'vaults',
      'chat_board_entries',
      'chat_boards',
      'mailbox_messages',
      'mailboxes',
    ]) {
      this.schema.dropTable(table)
    }
  }
}
