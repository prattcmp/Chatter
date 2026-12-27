import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * What this server does for Private mailboxes, whose mail it never has: it
 * wakes their owners' phones, and answers mail for them during a vacation if
 * they ask. The mail itself is in a vault it can't open (`vaults`), which
 * nothing here points to.
 */
export default class extends BaseSchema {
  async up() {
    // Would like to be woken now and then, to look for mail itself (PhoneMail).
    this.schema.alterTable('mail_devices', (table) => {
      table.boolean('fetches').notNullable().defaultTo(false)
    })

    // Scheduled mail: an id its owner's devices made up, and when it's due (MailWakes).
    this.schema.createTable('mail_wakes', (table) => {
      table.string('id', 43).primary()
      table
        .integer('user_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      table.dateTime('due_at').notNullable()
      // 0: not yet. 1: their phones were woken. 2: they were told.
      table.integer('told').notNullable().defaultTo(0)
      table.index(['told', 'due_at'])
    })

    // Vacation replies for a Private mailbox, for as long as they last (MailResponders).
    this.schema.createTable('mail_responders', (table) => {
      table.increments('id')
      table
        .integer('user_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      table.string('address', 254).notNullable()
      table.string('name', 100).nullable()
      table.text('access').notNullable()
      table.string('subject', 200).nullable()
      table.text('body').notNullable()
      table.dateTime('starts_at').notNullable()
      table.dateTime('ends_at').notNullable()
      table.bigInteger('uid_validity').nullable()
      table.bigInteger('last_uid').nullable()
      table.dateTime('checked_at').nullable()
      table.string('problem', 500).nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.unique(['user_id', 'address'])
    })
  }

  async down() {
    this.schema.dropTable('mail_responders')
    this.schema.dropTable('mail_wakes')
    this.schema.alterTable('mail_devices', (table) => table.dropColumn('fetches'))
  }
}
