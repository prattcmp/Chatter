import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * How many bytes each message took to bring in from its mail server, so
 * the mail one person syncs through Chatter can be capped (MailQuota)
 * with one sum instead of reading every message again.
 *
 * Messages already here get an estimate: their bodies plus their files.
 */
export default class extends BaseSchema {
  protected tableName = 'mail_messages'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.bigInteger('raw_size').unsigned().notNullable().defaultTo(0)
    })
    this.defer(async (db) => {
      await db.rawQuery(
        `update mail_messages set raw_size =
           coalesce(length(text_body), 0) + coalesce(length(html_body), 0) +
           coalesce((select sum(size) from mail_attachments where mail_attachments.message_id = mail_messages.id), 0)
         where source = 'imap'`
      )
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('raw_size')
    })
  }
}
