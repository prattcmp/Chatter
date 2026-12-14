import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Contact cards carry the version current when they were made. Raising it
 * turns off every card handed out before, so someone can take back a card
 * that went further than they meant.
 *
 * Adding a column doesn't rebuild the table, so this is safe on SQLite.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('users', (table) => {
      table.integer('card_version').unsigned().notNullable().defaultTo(0)
    })
  }

  async down() {
    this.schema.alterTable('users', (table) => {
      table.dropColumn('card_version')
    })
  }
}
