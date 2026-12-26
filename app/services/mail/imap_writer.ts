import logger from '@adonisjs/core/services/logger'
import type { Folder } from '#shared/mail/folders'
import { FLAG_BIT_KEYWORDS, flagKeywords } from '#shared/mail/flags'
import type { ImapFlow } from 'imapflow'
import Message from '#models/mail/message'
import MailAccount from '#models/mail/mail_account'
import MailAccountFolder from '#models/mail/mail_account_folder'
import CustomFolder from '#models/mail/custom_folder'
import { mailServerProblem } from '#services/mail/plain_errors'
import { withImap } from '#services/mail/imap_connection'
import { runInBackground } from '#services/mail/background'
import CourierChanges from '#services/mail/courier_changes'

/**
 * Changes made in Chatter to a message from an IMAP account, made on its
 * server too: read and starred, moves between folders, and deleting for
 * good. In the background, so the app answers at once; if the server
 * refuses, the account shows why (Settings → Mail accounts) and the next
 * sync brings back the server's view. For a mailbox its owner's devices
 * fetch, one of them makes the change (CourierChanges).
 */
export default class ImapWriter {
  static queueSync(message: Message, options: { moved?: boolean } = {}) {
    CourierChanges.queueUpdate(message, options.moved ?? false)
    if (!message.mailAccountId || !message.imapPath || !message.imapUid) return
    const id = message.id
    runInBackground(`imap sync for message ${id}`, () => this.sync(id, options.moved ?? false))
  }

  /** Deleting for good: the message is already gone here, so what's needed is copied first. */
  static queueDelete(message: Pick<Message, 'mailAccountId' | 'imapPath' | 'imapUid'>) {
    if (!message.mailAccountId || !message.imapPath || !message.imapUid) return
    const { mailAccountId, imapPath, imapUid } = message
    CourierChanges.queueDelete(mailAccountId, imapPath, imapUid)
    runInBackground(`imap delete ${mailAccountId}:${imapPath}:${imapUid}`, async () => {
      const account = await MailAccount.find(mailAccountId)
      if (!account?.canFetch) return
      await this.guard(account, () =>
        withImap(account, async (client) => {
          const lock = await client.getMailboxLock(imapPath)
          try {
            await client.messageDelete(String(imapUid), { uid: true })
          } finally {
            lock.release()
          }
        })
      )
    })
  }

  /** Many messages marked read at once ("Mark all as read"): one call per IMAP folder. */
  static queueMarkRead(messages: Message[]) {
    const groups = new Map<string, { accountId: number; path: string; uids: number[] }>()
    for (const message of messages) {
      CourierChanges.queueUpdate(message, false)
      if (!message.mailAccountId || !message.imapPath || !message.imapUid) continue
      const key = `${message.mailAccountId}:${message.imapPath}`
      const group = groups.get(key) ?? {
        accountId: message.mailAccountId,
        path: message.imapPath,
        uids: [],
      }
      group.uids.push(message.imapUid)
      groups.set(key, group)
    }
    for (const { accountId, path, uids } of groups.values()) {
      runInBackground(`imap mark read ${accountId}:${path}`, async () => {
        const account = await MailAccount.find(accountId)
        if (!account?.canFetch) return
        await this.guard(account, () =>
          withImap(account, async (client) => {
            const lock = await client.getMailboxLock(path)
            try {
              await client.messageFlagsAdd(uids.join(','), ['\\Seen'], { uid: true })
            } finally {
              lock.release()
            }
          })
        )
      })
    }
  }

  /**
   * The flag's color, as Apple Mail keeps it ($MailFlagBit0–2). A server
   * that doesn't take keywords just keeps the flag; the color stays here.
   */
  private static async writeFlagColor(client: ImapFlow, uid: string, message: Message) {
    const wanted = message.isStarred ? flagKeywords(message.flagColor ?? 'red') : []
    const unwanted = FLAG_BIT_KEYWORDS.filter((keyword) => !wanted.includes(keyword))
    try {
      if (wanted.length) await client.messageFlagsAdd(uid, [...wanted], { uid: true })
      await client.messageFlagsRemove(uid, [...unwanted], { uid: true })
    } catch (error) {
      logger.info({ err: error, messageId: message.id }, 'Server kept no flag color')
    }
  }

  /**
   * Where a message moved in Chatter goes on its server. A folder of your
   * own is made on the server, under the same name, the first time a
   * message from that account goes into it.
   */
  private static async destinationFor(client: ImapFlow, account: MailAccount, message: Message) {
    if (message.folder !== 'custom') return this.pathFor(account.id, message.folder)
    if (!message.customFolderId) return null
    const row = await MailAccountFolder.query()
      .where('mailAccountId', account.id)
      .where('customFolderId', message.customFolderId)
      .where('ignored', false)
      .first()
    if (row) return row.path
    const folder = await CustomFolder.find(message.customFolderId)
    if (!folder) return null
    const created = await client.mailboxCreate(folder.name)
    await MailAccountFolder.updateOrCreate(
      { mailAccountId: account.id, path: created.path },
      { folder: 'custom', customFolderId: folder.id, ignored: false }
    )
    return created.path
  }

  static async pathFor(accountId: number, folder: Folder) {
    const row = await MailAccountFolder.query()
      .where('mailAccountId', accountId)
      .where('folder', folder)
      .first()
    return row?.path ?? null
  }

  private static async sync(id: number, moved: boolean) {
    const message = await Message.find(id)
    if (!message?.mailAccountId || !message.imapPath || !message.imapUid) return
    const account = await MailAccount.find(message.mailAccountId)
    if (!account?.canFetch) return

    await this.guard(account, () =>
      withImap(account, async (client) => {
        const lock = await client.getMailboxLock(message.imapPath!)
        try {
          const uid = String(message.imapUid)
          const flags = { seen: '\\Seen', flagged: '\\Flagged' }
          if (message.isRead) await client.messageFlagsAdd(uid, [flags.seen], { uid: true })
          else await client.messageFlagsRemove(uid, [flags.seen], { uid: true })
          if (message.isStarred) await client.messageFlagsAdd(uid, [flags.flagged], { uid: true })
          else await client.messageFlagsRemove(uid, [flags.flagged], { uid: true })
          await this.writeFlagColor(client, uid, message)

          if (!moved) return
          const destination = await this.destinationFor(client, account, message)
          if (!destination || destination === message.imapPath) {
            // No such folder on that server: the move stays in Chatter only.
            if (!destination) logger.info({ accountId: account.id }, 'No IMAP folder to move into')
            return
          }
          const result = await client.messageMove(uid, destination, { uid: true })
          const newUid = result && result.uidMap ? result.uidMap.get(Number(uid)) : undefined
          message.imapPath = destination
          message.imapUid = newUid ?? null
          await message.save()
        } finally {
          lock.release()
        }
      })
    )
  }

  private static async guard(account: MailAccount, work: () => Promise<unknown>) {
    try {
      await work()
    } catch (error) {
      account.lastSyncError = `Couldn't make a change on the mail server: ${mailServerProblem(error, 'incoming')}`
      await account.save()
      throw error
    }
  }
}
