import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * End-to-end encryption. The server stores public keys, opaque wrapped key
 * backups and ciphertext only. Nothing here can be decrypted server-side.
 */
export default class extends BaseSchema {
  async up() {
    /** One identity per user; private halves are wrapped by the user's AMK. */
    this.schema.createTable('e2ee_identities', (table) => {
      table.integer('user_id').unsigned().primary().references('users.id').onDelete('CASCADE')
      table.string('ik_sig_pub', 64).notNullable()
      table.string('ik_dh_pub', 64).notNullable()
      table.string('binding', 128).notNullable()
      table.text('wrapped_secrets').notNullable()
      // Bumped on reset; compare-and-set guards concurrent setups.
      table.integer('version').notNullable().defaultTo(1)
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })

    /** Ways to unwrap the AMK: passkey PRF, recovery key, passphrase. */
    this.schema.createTable('e2ee_unlock_methods', (table) => {
      table.increments('id').notNullable()
      table.integer('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE')
      table.string('kind', 16).notNullable()
      table.string('credential_id', 1024).nullable()
      table.string('salt', 64).notNullable()
      table.text('kdf_params').notNullable()
      table.text('wrapped_amk').notNullable()
      table.string('label', 64).nullable()
      table.timestamp('created_at').notNullable()
      table.index(['user_id'])
    })

    /** One per browser. Signed by the user's identity key. */
    this.schema.createTable('e2ee_devices', (table) => {
      table.increments('id').notNullable()
      table.string('public_id', 32).notNullable().unique()
      table.integer('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE')
      table.string('name', 64).notNullable()
      table.string('cert', 128).notNullable()
      table.integer('spk_id').notNullable()
      table.string('spk_pub', 64).notNullable()
      table.string('spk_sig', 128).notNullable()
      table.integer('pq_id').notNullable()
      table.text('pq_pub').notNullable()
      table.string('pq_sig', 128).notNullable()
      table.timestamp('last_seen_at').nullable()
      table.timestamp('revoked_at').nullable()
      table.timestamp('created_at').notNullable()
      table.index(['user_id', 'revoked_at'])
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
      table.string('kind', 8).notNullable()
      table.integer('key_id').notNullable()
      table.text('pub').notNullable()
      table.string('sig', 128).notNullable()
      table.unique(['device_id', 'kind', 'key_id'])
    })

    /**
     * Pre-generated decoy bundles (private keys discarded). Assigned to an
     * email the first time someone without a name reveal asks for keys of
     * a participant who has no devices, so fetching keys never reveals
     * whether an email has an account.
     */
    this.schema.createTable('e2ee_decoy_bundles', (table) => {
      table.increments('id').notNullable()
      table.string('email', 254).nullable().unique()
      table.string('device_id', 32).notNullable().unique()
      table.text('bundle').notNullable()
      table.timestamp('created_at').notNullable()
    })

    /** Per-device ciphertexts, deleted once the device acknowledges them. */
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
      table.text('body').notNullable()
      table.timestamp('created_at').notNullable()
      table.unique(['message_id', 'recipient_device_id'])
      table.index(['recipient_device_id', 'id'])
    })

    /** Each user's own archive, encrypted under their history key. */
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
      table.text('body').notNullable()
      table.timestamp('created_at').notNullable()
      table.unique(['user_id', 'message_id'])
      table.index(['user_id', 'conversation_id', 'message_id'])
    })
  }

  async down() {
    this.schema.dropTableIfExists('e2ee_history_items')
    this.schema.dropTableIfExists('e2ee_envelopes')
    this.schema.dropTableIfExists('e2ee_decoy_bundles')
    this.schema.dropTableIfExists('e2ee_one_time_prekeys')
    this.schema.dropTableIfExists('e2ee_devices')
    this.schema.dropTableIfExists('e2ee_unlock_methods')
    this.schema.dropTableIfExists('e2ee_identities')
  }
}
