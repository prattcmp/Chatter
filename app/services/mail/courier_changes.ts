import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import type Message from '#models/mail/message'
import { sqlTime } from '#services/database'
import { runInBackground } from '#services/mail/background'

/**
 * Changes made in Chatter to mail in a mailbox that its owner's devices
 * fetch: kept until one of them has made the change on the mail server
 * (CourierService hands them out). Nothing for other mailboxes.
 */
export default class CourierChanges {
  /** The message was read, flagged or moved. */
  static queueUpdate(message: Message, moved: boolean) {
    const { id, mailAccountId, imapPath, imapUid } = message
    // Written here, and not seen on its server yet: there's nothing to change there.
    if (!mailAccountId || (!imapPath && message.source !== 'imap')) return
    this.queue(mailAccountId, async () => {
      // Once moved, always moved, until that's done.
      const changed = await db
        .from('mail_changes')
        .where('message_id', id)
        .update({ version: db.raw('version + 1'), ...(moved ? { moved: true } : {}) })
      if (Number(Array.isArray(changed) ? changed[0] : changed)) return
      // Deleted meanwhile: queueDelete says so.
      if (!(await db.from('mail_messages').where('id', id).select('id').first())) return
      await this.add(mailAccountId, { message_id: id, moved, path: imapPath, uid: imapUid ?? null })
    })
  }

  /** It was deleted for good. */
  static queueDelete(mailAccountId: number, path: string, uid: number) {
    this.queue(mailAccountId, () =>
      this.add(mailAccountId, { message_id: null, moved: false, path, uid })
    )
  }

  private static queue(mailAccountId: number, work: () => Promise<void>) {
    runInBackground(`change for the devices of mail account ${mailAccountId}`, async () => {
      const account = await db
        .from('mail_accounts')
        .where('id', mailAccountId)
        .where('fetched_by', 'devices')
        .select('id')
        .first()
      if (account) await work()
    })
  }

  private static async add(
    mailAccountId: number,
    change: { message_id: number | null; moved: boolean; path: string | null; uid: number | null }
  ) {
    await db.table('mail_changes').insert({
      mail_account_id: mailAccountId,
      message_id: change.message_id,
      moved: change.moved,
      imap_path: change.path,
      imap_uid: change.uid,
      created_at: sqlTime(DateTime.now()),
    })
  }
}
