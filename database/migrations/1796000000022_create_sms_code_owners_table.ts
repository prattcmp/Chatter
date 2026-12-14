import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * With Bird Verify there's one code per number at a time, made by Bird. This
 * records which request that code was sent for, so it works only there: not
 * in another session that also has a code pending for the same number.
 * `phone_key` is a keyed hash of the number, not the number itself.
 */
export default class extends BaseSchema {
  protected tableName = 'sms_code_owners'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.string('phone_key', 64).primary()
      table.string('owner', 43).notNullable()
      table.timestamp('expires_at').notNullable()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
