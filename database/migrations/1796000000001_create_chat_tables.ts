import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Conversations and their (fixed) participant sets. Message *content*
 * never touches the server: `messages` holds metadata only, and the
 * end-to-end encrypted payloads live in `e2ee_envelopes` (see the next
 * migration).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('conversations', (table) => {
      table.increments('id').notNullable()
      // HMAC (server secret) of the sorted participant emails: one chat per
      // participant set, and clients can't use it to test email guesses.
      table.string('participant_key', 64).notNullable().unique()
      table
        .integer('created_by_user_id')
        .unsigned()
        .nullable()
        .references('users.id')
        .onDelete('SET NULL')
      table.timestamp('last_message_at').nullable().index()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })

    this.schema.createTable('conversation_participants', (table) => {
      table.increments('id').notNullable()
      // Random, per conversation: how clients refer to a participant without
      // learning their user id (or whether they have one).
      table.string('public_handle', 32).notNullable().unique()
      table
        .integer('conversation_id')
        .unsigned()
        .notNullable()
        .references('conversations.id')
        .onDelete('CASCADE')
      // Null until the invitee has an account (claimed on sign-in).
      table
        .integer('user_id')
        .unsigned()
        .nullable()
        .references('users.id')
        .onDelete('SET NULL')
        .index()
      table.string('email', 254).notNullable().index()
      table
        .integer('invited_by_user_id')
        .unsigned()
        .nullable()
        .references('users.id')
        .onDelete('SET NULL')
      table.timestamp('last_read_at').nullable()
      table.timestamp('created_at').notNullable()
      table.unique(['conversation_id', 'email'])
    })

    this.schema.createTable('messages', (table) => {
      table.increments('id').notNullable()
      table
        .integer('conversation_id')
        .unsigned()
        .notNullable()
        .references('conversations.id')
        .onDelete('CASCADE')
      table
        .integer('sender_user_id')
        .unsigned()
        .notNullable()
        .references('users.id')
        .onDelete('CASCADE')
      table.string('sender_device_id', 32).notNullable()
      // Chosen by the sender; also inside the ciphertext, so the server
      // can't swap messages around.
      table.string('client_message_id', 64).notNullable()
      table.timestamp('created_at').notNullable()
      table.unique(['sender_user_id', 'client_message_id'])
      table.index(['conversation_id', 'id'])
    })

    /**
     * "viewer may see subject's name". Written when subject invites viewer
     * or sends a message to a conversation viewer is in.
     */
    this.schema.createTable('name_reveals', (table) => {
      table.increments('id').notNullable()
      table
        .integer('subject_user_id')
        .unsigned()
        .notNullable()
        .references('users.id')
        .onDelete('CASCADE')
      table
        .integer('viewer_user_id')
        .unsigned()
        .notNullable()
        .references('users.id')
        .onDelete('CASCADE')
        .index()
      table.timestamp('created_at').notNullable()
      table.unique(['subject_user_id', 'viewer_user_id'])
    })
  }

  async down() {
    this.schema.dropTable('name_reveals')
    this.schema.dropTable('messages')
    this.schema.dropTable('conversation_participants')
    this.schema.dropTable('conversations')
  }
}
