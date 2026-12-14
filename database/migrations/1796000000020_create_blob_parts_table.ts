import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Videos are sent in parts. Part 0 is the `blobs` row itself, which now
 * says how many parts there will be; the rest go in `blob_parts`, each a
 * request of its own, and expire with it.
 *
 * Adding a column doesn't rebuild the table, so this is safe on SQLite.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('blobs', (table) => {
      table.integer('parts').notNullable().defaultTo(1)
    })

    this.schema.createTable('blob_parts', (table) => {
      table.string('blob_id', 22).notNullable()
      table.integer('idx').notNullable()
      table.text('body', 'mediumtext').notNullable()
      table.string('expires_on', 10).notNullable().index()
      table.primary(['blob_id', 'idx'])
    })
  }

  async down() {
    this.schema.dropTable('blob_parts')
    this.schema.alterTable('blobs', (table) => {
      table.dropColumn('parts')
    })
  }
}
