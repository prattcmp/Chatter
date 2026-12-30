import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Lets a replaced "stay signed in" token be told from a stolen one
 * (RememberedSignInService). A token's family is the sign-in it descends
 * from: that sign-in's own token (no family) and every one that took over.
 */
export default class extends BaseSchema {
  protected tableName = 'remember_me_tokens'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.integer('family').unsigned().nullable().index()
      table.integer('replaces').unsigned().nullable()
      // When the device showed that it has the token after this one.
      table.timestamp('replaced_at').nullable()
      // Signed out, or a token of the family was used by two devices.
      table.timestamp('revoked_at').nullable()
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropIndex(['family'])
      table.dropColumns('family', 'replaces', 'replaced_at', 'revoked_at')
    })
  }
}
