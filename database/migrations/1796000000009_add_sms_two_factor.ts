import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Text-message two-factor authentication: the number sign-in codes go to
 * (E.164). Separate from `phone`, the number people can message you at:
 * using a number for 2FA doesn't have to make you reachable there.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('users', (table) => {
      table.string('two_factor_phone', 16).nullable()
    })
  }

  async down() {
    this.schema.alterTable('users', (table) => {
      table.dropColumn('two_factor_phone')
    })
  }
}
