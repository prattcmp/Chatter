import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * End-to-end encryption protocol v2: hybrid Ed25519 + ML-DSA-87 identities,
 * device certificates covering the signed and last-resort prekeys, and
 * one-time prekeys uploaded in signed Merkle batches.
 *
 * Pre-release reset: v1 key material can't be upgraded server-side (the
 * server never holds private keys), so all e2ee tables are recreated empty.
 * Users set up encryption again; chats and message metadata are kept, and
 * old messages show as unreadable.
 */
const TABLES = [
  'e2ee_history_items',
  'e2ee_envelopes',
  'e2ee_decoy_bundles',
  'e2ee_one_time_prekeys',
  'e2ee_prekey_batches',
  'e2ee_devices',
  'e2ee_unlock_methods',
  'e2ee_identities',
]

export default class extends BaseSchema {
  async up() {
    for (const table of TABLES) this.schema.dropTableIfExists(table)

    this.schema.createTable('e2ee_identities', (table) => {
      table.integer('user_id').unsigned().primary().references('users.id').onDelete('CASCADE')
      table.string('ik_sig_pub', 64).notNullable()
      table.string('ik_dh_pub', 64).notNullable()
      table.text('ik_pq_pub', 'mediumtext').notNullable()
      // Hybrid signature, JSON { ed, pq }.
      table.text('binding', 'mediumtext').notNullable()
      table.text('wrapped_secrets', 'mediumtext').notNullable()
      table.integer('version').notNullable().defaultTo(1)
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })

    this.schema.createTable('e2ee_unlock_methods', (table) => {
      table.increments('id').notNullable()
      table.integer('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE')
      table.string('kind', 16).notNullable()
      table.string('credential_id', 1024).nullable()
      table.string('salt', 64).notNullable()
      table.text('kdf_params', 'mediumtext').notNullable()
      table.text('wrapped_amk', 'mediumtext').notNullable()
      table.string('label', 64).nullable()
      table.timestamp('created_at').notNullable()
      table.index(['user_id'])
    })

    this.schema.createTable('e2ee_devices', (table) => {
      table.increments('id').notNullable()
      table.string('public_id', 32).notNullable().unique()
      table.integer('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE')
      table.string('name', 64).notNullable()
      // Hybrid signature (JSON) over device id + both prekeys below.
      table.text('cert', 'mediumtext').notNullable()
      table.integer('spk_id').notNullable()
      table.string('spk_pub', 64).notNullable()
      table.integer('pq_id').notNullable()
      table.text('pq_pub', 'mediumtext').notNullable()
      table.timestamp('last_seen_at').nullable()
      table.timestamp('revoked_at').nullable()
      table.timestamp('created_at').notNullable()
      table.index(['user_id', 'revoked_at'])
    })

    /** One signed Merkle root per upload of one-time prekeys. */
    this.schema.createTable('e2ee_prekey_batches', (table) => {
      table.increments('id').notNullable()
      table
        .integer('device_id')
        .unsigned()
        .notNullable()
        .references('e2ee_devices.id')
        .onDelete('CASCADE')
      table.string('batch_id', 32).notNullable()
      table.string('root', 64).notNullable()
      table.integer('count').notNullable()
      table.text('sig', 'mediumtext').notNullable()
      table.unique(['device_id', 'batch_id'])
    })

    /** Consumed (deleted) when handed out. */
    this.schema.createTable('e2ee_one_time_prekeys', (table) => {
      table.increments('id').notNullable()
      table
        .integer('device_id')
        .unsigned()
        .notNullable()
        .references('e2ee_devices.id')
        .onDelete('CASCADE')
      table
        .integer('batch_ref')
        .unsigned()
        .notNullable()
        .references('e2ee_prekey_batches.id')
        .onDelete('CASCADE')
      table.string('kind', 8).notNullable()
      table.integer('key_id').notNullable()
      table.text('pub', 'mediumtext').notNullable()
      table.integer('leaf_index').notNullable()
      // JSON array of base64url hashes.
      table.text('path', 'mediumtext').notNullable()
      table.unique(['device_id', 'kind', 'key_id'])
      table.index(['device_id', 'kind'])
    })

    this.schema.createTable('e2ee_decoy_bundles', (table) => {
      table.increments('id').notNullable()
      table.string('email', 254).nullable().unique()
      table.string('device_id', 32).notNullable().unique()
      table.text('bundle', 'mediumtext').notNullable()
      table.timestamp('created_at').notNullable()
    })

    this.schema.createTable('e2ee_envelopes', (table) => {
      table.increments('id').notNullable()
      table
        .integer('message_id')
        .unsigned()
        .notNullable()
        .references('messages.id')
        .onDelete('CASCADE')
      table
        .integer('recipient_device_id')
        .unsigned()
        .notNullable()
        .references('e2ee_devices.id')
        .onDelete('CASCADE')
      table.text('body', 'mediumtext').notNullable()
      table.timestamp('created_at').notNullable()
      table.unique(['message_id', 'recipient_device_id'])
      table.index(['recipient_device_id', 'id'])
    })

    this.schema.createTable('e2ee_history_items', (table) => {
      table.increments('id').notNullable()
      table.integer('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE')
      table
        .integer('conversation_id')
        .unsigned()
        .notNullable()
        .references('conversations.id')
        .onDelete('CASCADE')
      table
        .integer('message_id')
        .unsigned()
        .notNullable()
        .references('messages.id')
        .onDelete('CASCADE')
      table.text('body', 'mediumtext').notNullable()
      table.timestamp('created_at').notNullable()
      table.unique(['user_id', 'message_id'])
      table.index(['user_id', 'conversation_id', 'message_id'])
    })
  }

  /**
   * Rolling back drops the v2 tables; re-running the v1 migration's `up`
   * is then needed for v1 tables (v1 data is gone either way).
   */
  async down() {
    for (const table of TABLES) this.schema.dropTableIfExists(table)
  }
}
