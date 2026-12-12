import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Encrypted images. `blobs` holds each one as sent, sealed once for a whole
 * chat, until it expires: whoever has its id and token can fetch it, and
 * nothing here says who sent it or to whom. `vault_blobs` holds the images
 * someone kept, sealed with their vault key, apart from `vault_items` so a
 * sync doesn't download them all.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('blobs', (table) => {
      table.string('id', 22).primary()
      table.string('token_hash', 43).notNullable()
      table.text('body', 'mediumtext').notNullable()
      table.string('expires_on', 10).notNullable().index()
    })

    this.schema.createTable('vault_blobs', (table) => {
      table.string('vault_id', 22).notNullable().references('vaults.id').onDelete('CASCADE')
      table.string('key', 43).notNullable()
      table.text('body', 'mediumtext').notNullable()
      table.primary(['vault_id', 'key'])
    })
  }

  async down() {
    this.schema.dropTable('vault_blobs')
    this.schema.dropTable('blobs')
  }
}
