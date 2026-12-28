/**
 * Proton's own folders and labels, as Proton Mail Bridge shows them over IMAP:
 * "Folders/<name>" is a folder (a message is in one), and "Labels/<name>" a
 * label (on any number of messages, each of which is in its folder too, and
 * shown again under the label as a copy of the same message).
 *
 * Here a Proton folder is a folder of your own, under its own name, and a
 * Proton label is a Chatter label on the messages that have it. Labels go
 * both ways: put on or taken off in Chatter, renamed or deleted, the same
 * happens at Proton. Bridge does that when a message is copied into a label's
 * folder or deleted from it, and when the folder is renamed or deleted.
 */
import type { ImapFlow } from 'imapflow'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import type { Listed } from '#shared/mail/server_folders'
import CustomFolder from '#models/mail/custom_folder'
import Label from '#models/mail/label'
import MailAccount from '#models/mail/mail_account'
import MailAccountFolder from '#models/mail/mail_account_folder'
import Message from '#models/mail/message'
import MailSeal from '#services/mail/mail_seal'
import { withImap } from '#services/mail/imap_connection'
import { runInBackground } from '#services/mail/background'
import { mailServerProblem } from '#services/mail/plain_errors'
import { sqlTime } from '#services/database'

const FOLDERS = 'Folders/'
const LABELS = 'Labels/'
/** As many as a query takes at once (SQLite's limit is 999). */
const CHUNK = 400
/** How long a label put on in Chatter may take to show at Proton before sync believes Proton. */
const SETTLING_MINUTES = 5

export const isProton = (account: Pick<MailAccount, 'provider'>) => account.provider === 'proton'

/** What one of Bridge's mailboxes is. Null: neither (the Inbox, Sent and the like). */
export function protonKind(path: string): { kind: 'folder' | 'label'; name: string } | null {
  for (const [prefix, kind] of [
    [FOLDERS, 'folder'],
    [LABELS, 'label'],
  ] as const) {
    const name = path.startsWith(prefix) ? path.slice(prefix.length).trim() : ''
    if (name) return { kind, name: name.slice(0, 200) }
  }
  return null
}

/** "Folders" and "Labels" themselves only hold the others. */
export const isProtonContainer = (path: string) => path === 'Folders' || path === 'Labels'

const labelPath = (name: string) => `${LABELS}${name}`
export const folderPath = (name: string) => `${FOLDERS}${name}`

const chunks = <T>(list: T[]) =>
  Array.from({ length: Math.ceil(list.length / CHUNK) }, (_, i) =>
    list.slice(i * CHUNK, (i + 1) * CHUNK)
  )

export default class ProtonFolders {
  /* -------------------------------- From Proton ------------------------------- */

  /**
   * Before the folders are synced: what an earlier Chatter made of these. A
   * "Folders/Work" folder is called "Work" now, and a "Labels/…" folder goes,
   * with its copies of messages that are in their own folders as well.
   */
  static async tidy(account: MailAccount) {
    const rows = await MailAccountFolder.query()
      .where('mailAccountId', account.id)
      .where('folder', 'custom')
      .whereNotNull('customFolderId')
    for (const row of rows) {
      const kind = protonKind(row.path)
      if (!kind) continue
      const folder = await CustomFolder.find(row.customFolderId!)
      if (kind.kind === 'label') {
        await this.dropLabelFolder(account, row)
        if (folder) await this.dropIfEmpty(folder)
      } else if (folder && folder.name === row.path) {
        await this.rename(account, row, folder, kind.name)
      }
    }
  }

  /** A Proton folder's Chatter folder, under its own name: that one's, if there is one already. */
  private static async rename(
    account: MailAccount,
    row: MailAccountFolder,
    folder: CustomFolder,
    name: string
  ) {
    const same = await CustomFolder.query()
      .where('userId', account.userId)
      .where('name', name)
      .whereNot('id', folder.id)
      .first()
    if (!same) {
      folder.name = name
      await folder.save()
      return
    }
    await Message.query()
      .where('userId', account.userId)
      .where('customFolderId', folder.id)
      .update({ customFolderId: same.id })
    row.customFolderId = same.id
    await row.save()
    await this.dropIfEmpty(folder)
  }

  private static async dropLabelFolder(account: MailAccount, row: MailAccountFolder) {
    const copies = await Message.query()
      .where('mailAccountId', account.id)
      .where('imapPath', row.path)
    for (const message of copies) await message.delete()
    await row.delete()
  }

  /** Made by sync for a server's folder: once nothing is in it any more, it goes. */
  private static async dropIfEmpty(folder: CustomFolder) {
    const used = await MailAccountFolder.query().where('customFolderId', folder.id).first()
    const holds = await Message.query().where('customFolderId', folder.id).first()
    if (!used && !holds) await folder.delete()
  }

  /**
   * After new mail: each Proton label is a Chatter label of the same name, on
   * just the messages that have it at Proton. Messages not here yet get it
   * when they come. A label Chatter has on a message with no Message-ID can't
   * be matched, so it's left as it is.
   */
  static async syncLabels(client: ImapFlow, account: MailAccount, listed: Listed[]) {
    for (const entry of listed) {
      if (entry.flags?.has('\\Noselect') || entry.flags?.has('\\NonExistent')) continue
      const kind = protonKind(entry.path)
      if (kind?.kind !== 'label') continue
      try {
        await this.syncLabel(client, account, entry.path, kind.name)
      } catch (error) {
        logger.warn({ err: error, accountId: account.id }, 'Proton label not synced')
      }
    }
  }

  private static async syncLabel(
    client: ImapFlow,
    account: MailAccount,
    path: string,
    name: string
  ) {
    const label = await Label.firstOrCreate(
      { userId: account.userId, name },
      { userId: account.userId, name, color: 'gray' }
    )
    const ids = await this.messageIdsIn(client, path)
    const sealed = Boolean(await MailSeal.keyOf(account.userId))
    const wanted = new Set<number>()
    for (const part of chunks([...ids])) {
      const known = sealed ? part.flatMap((id) => [id, MailSeal.hash(account.userId, id)]) : part
      const found = await Message.query()
        .where('mailAccountId', account.id)
        .whereIn('messageId', known)
        .select('id')
      for (const message of found) wanted.add(message.id)
    }
    const had: { message_id: number }[] = await db
      .from('mail_message_labels')
      .join('mail_messages', 'mail_messages.id', 'mail_message_labels.message_id')
      .where('mail_message_labels.label_id', label.id)
      .where('mail_messages.mail_account_id', account.id)
      .whereNotNull('mail_messages.message_id')
      .select('mail_message_labels.message_id')
    const has = new Set(had.map((row) => Number(row.message_id)))
    // Labels changed here just now (by you, or a rule) may not be at Proton yet:
    // those messages wait. Mail that has only just come gets Proton's at once.
    const cutoff = sqlTime(DateTime.now().minus({ minutes: SETTLING_MINUTES }))
    const add: number[] = []
    for (const part of chunks([...wanted].filter((id) => !has.has(id)))) {
      const ready = await Message.query()
        .whereIn('id', part)
        .where((query) => query.where('updatedAt', '<', cutoff).orWhere('createdAt', '>=', cutoff))
        .select('id')
      add.push(...ready.map((message) => message.id))
    }
    const remove: number[] = []
    for (const part of chunks([...has].filter((id) => !wanted.has(id)))) {
      const ready = await Message.query()
        .whereIn('id', part)
        .where('updatedAt', '<', cutoff)
        .select('id')
      remove.push(...ready.map((message) => message.id))
    }
    for (const part of chunks(add)) {
      await db
        .table('mail_message_labels')
        .multiInsert(part.map((id) => ({ message_id: id, label_id: label.id })))
    }
    for (const part of chunks(remove)) {
      await db
        .from('mail_message_labels')
        .where('label_id', label.id)
        .whereIn('message_id', part)
        .delete()
    }
    // Stamped as changed, so on-device search copies pick it up.
    for (const part of chunks([...add, ...remove])) {
      await Message.query()
        .whereIn('id', part)
        .update({ updatedAt: sqlTime(DateTime.now()) })
    }
  }

  /** The Message-IDs of what's in one of Bridge's mailboxes. */
  private static async messageIdsIn(client: ImapFlow, path: string) {
    const ids = new Set<string>()
    const lock = await client.getMailboxLock(path, { readOnly: true })
    try {
      if (!client.mailbox || client.mailbox.exists === 0) return ids
      for await (const item of client.fetch('1:*', { uid: true, envelope: true })) {
        if (item.envelope?.messageId) ids.add(item.envelope.messageId)
      }
    } finally {
      lock.release()
    }
    return ids
  }

  /* --------------------------------- To Proton -------------------------------- */

  /** Labels put on or taken off a message in Chatter: the same at Proton. */
  static queueLabels(message: Message, before: number[], after: number[]) {
    const added = after.filter((id) => !before.includes(id))
    const removed = before.filter((id) => !after.includes(id))
    if (!added.length && !removed.length) return
    if (!message.mailAccountId || !message.imapPath || !message.imapUid) return
    const { id, mailAccountId } = message
    runInBackground(`proton labels for message ${id}`, async () => {
      const account = await MailAccount.find(mailAccountId)
      if (!account?.canFetch || !isProton(account)) return
      const fresh = await Message.find(id)
      if (!fresh?.imapPath || !fresh.imapUid) return
      const named = async (ids: number[]) => {
        const labels = ids.length ? await Label.query().whereIn('id', ids) : []
        return labels.map((label) => label.name)
      }
      const [put, taken] = [await named(added), await named(removed)]
      await this.guard(account, () =>
        withImap(account, async (client) => {
          for (const name of put) await this.copyInto(client, fresh, labelPath(name))
          for (const name of taken) await this.deleteFrom(client, fresh, labelPath(name))
        })
      )
    })
  }

  private static async copyInto(client: ImapFlow, message: Message, path: string) {
    // Bridge makes a Proton label for a new mailbox under "Labels/".
    await client.mailboxCreate(path).catch(() => undefined)
    const lock = await client.getMailboxLock(message.imapPath!)
    try {
      await client.messageCopy(String(message.imapUid), path, { uid: true })
    } finally {
      lock.release()
    }
  }

  /** Its copy in the label's mailbox: deleted there, Bridge takes the label off. */
  private static async deleteFrom(client: ImapFlow, message: Message, path: string) {
    if (!message.messageId) return
    const lock = await client.getMailboxLock(path).catch(() => null)
    if (!lock) return
    try {
      if (!client.mailbox || client.mailbox.exists === 0) return
      const uids: number[] = []
      for await (const item of client.fetch('1:*', { uid: true, envelope: true })) {
        const id = item.envelope?.messageId
        if (!id) continue
        if (id === message.messageId || MailSeal.hash(message.userId, id) === message.messageId) {
          uids.push(item.uid)
        }
      }
      if (uids.length) await client.messageDelete(uids.join(','), { uid: true })
    } finally {
      lock.release()
    }
  }

  /** A label renamed in Chatter: renamed at Proton, in each Proton account that has it. */
  static queueRename(userId: number, from: string, to: string) {
    if (from === to) return
    this.eachAccount(userId, `proton label rename`, (client) =>
      client.mailboxRename(labelPath(from), labelPath(to))
    )
  }

  /** A label deleted in Chatter: deleted at Proton too. Its messages stay where they are. */
  static queueDelete(userId: number, name: string) {
    this.eachAccount(userId, `proton label delete`, (client) =>
      client.mailboxDelete(labelPath(name))
    )
  }

  private static eachAccount(
    userId: number,
    name: string,
    work: (client: ImapFlow) => Promise<unknown>
  ) {
    runInBackground(`${name} for user ${userId}`, async () => {
      const accounts = await MailAccount.query().where('userId', userId).where('provider', 'proton')
      for (const account of accounts) {
        if (!account.canFetch) continue
        // Not there (that account doesn't have the label): nothing to do.
        await withImap(account, (client) => work(client).catch(() => undefined)).catch((error) =>
          logger.warn({ err: error, accountId: account.id }, 'Proton label not changed')
        )
      }
    })
  }

  private static async guard(account: MailAccount, work: () => Promise<unknown>) {
    try {
      await work()
    } catch (error) {
      account.lastSyncError = `Couldn't make a change on the mail server: ${mailServerProblem(error, 'incoming', account)}`
      await account.save()
      throw error
    }
  }
}
