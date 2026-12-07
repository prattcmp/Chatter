import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Invite emails to addresses without an account (see InviteMailService).
 * Both tables key on an HMAC of the email (keyed with APP_KEY), never the
 * address itself: they're about people who never signed up.
 */
export default class extends BaseSchema {
  async up() {
    // One row per invite email sent, for the per-address limits. Rows older
    // than the longest window are pruned as new ones are written.
    this.schema.createTable('invite_emails', (table) => {
      table.increments('id').notNullable()
      table.string('email_key', 64).notNullable()
      table.timestamp('sent_at').notNullable()
      table.index(['email_key', 'sent_at'])
    })

    // Addresses that asked not to get invite emails.
    this.schema.createTable('invite_opt_outs', (table) => {
      table.string('email_key', 64).primary()
      table.timestamp('created_at').notNullable()
    })
  }

  async down() {
    this.schema.dropTable('invite_opt_outs')
    this.schema.dropTable('invite_emails')
  }
}
