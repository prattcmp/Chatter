import { DateTime } from 'luxon'
import type { ImapFlow, ListResponse } from 'imapflow'
import logger from '@adonisjs/core/services/logger'
import type { Folder } from '#shared/mail/folders'
import { colorFromKeywords } from '#shared/mail/flags'
import MailAccount from '#models/mail/mail_account'
import MailAccountFolder from '#models/mail/mail_account_folder'
import CustomFolder from '#models/mail/custom_folder'
import Message from '#models/mail/message'
import { mailServerProblem } from '#services/mail/plain_errors'
import { storeRawMessage } from '#services/mail/mail_store'
import { imapClient } from '#services/mail/imap_connection'
import PhoneMail from '#services/mail/phone_mail'
import MailQuota, { quotaFullError, type SyncBudget } from '#services/mail/mail_quota'

/** The first sync of a folder brings at most this many of its newest messages. */
export const FIRST_FETCH_LIMIT = 200
/** Read and starred are brought up to date for this many of a folder's newest messages. */
const FLAG_WINDOW = 500

export type SyncResult = { fetched: number; error: string | null }

/** Syncs under way, by account id. */
const running = new Map<number, Promise<SyncResult>>()

/** IMAP's special-use marks (RFC 6154), and the names servers commonly use without them. */
const SPECIAL_USE: Record<string, Folder> = {
  '\\Sent': 'sent',
  '\\Archive': 'archive',
  '\\Junk': 'junk',
  '\\Trash': 'trash',
}
const COMMON_NAMES: Record<Folder, string[]> = {
  inbox: ['inbox'],
  snoozed: [],
  drafts: [],
  scheduled: [],
  custom: [],
  sent: ['sent', 'sent items', 'sent messages', 'sent mail'],
  archive: ['archive', 'archives'],
  junk: ['junk', 'spam', 'junk e-mail', 'junk email', 'bulk mail'],
  trash: ['trash', 'deleted items', 'deleted messages', 'bin'],
}

type Listed = Pick<ListResponse, 'path' | 'name' | 'specialUse' | 'flags'>

/** Which IMAP folder is which Chatter folder. Drafts stay in Chatter (they're edited here). */
export function mapFolders(list: Listed[]) {
  const map = new Map<Folder, string>()
  const selectable = list.filter((entry) => !entry.flags?.has('\\Noselect'))
  for (const entry of selectable) {
    if (entry.path.toUpperCase() === 'INBOX') map.set('inbox', entry.path)
    const special = entry.specialUse ? SPECIAL_USE[entry.specialUse] : undefined
    if (special && !map.has(special)) map.set(special, entry.path)
  }
  for (const [folder, names] of Object.entries(COMMON_NAMES) as [Folder, string[]][]) {
    if (map.has(folder)) continue
    const match = selectable.find(
      (entry) =>
        names.includes(entry.name.toLowerCase()) || names.includes(entry.path.toLowerCase())
    )
    if (match) map.set(folder, match.path)
  }
  return map
}

/** Folders on a server that aren't Chatter's usual ones, or Gmail's own views, or drafts. */
const NOT_CUSTOM_USE = new Set(['\\All', '\\Drafts', '\\Flagged', '\\Important'])
const NOT_CUSTOM_NAMES = new Set(['drafts', 'draft', 'outbox', 'notes', 'templates'])

export function customFolders(list: Listed[], mapped: Set<string>) {
  return list.filter(
    (entry) =>
      !entry.flags?.has('\\Noselect') &&
      !entry.flags?.has('\\NonExistent') &&
      !mapped.has(entry.path) &&
      !(entry.specialUse && NOT_CUSTOM_USE.has(entry.specialUse)) &&
      !(entry.specialUse && SPECIAL_USE[entry.specialUse]) &&
      !/^\[(Gmail|Google Mail)\](\/|$)/i.test(entry.path) &&
      !NOT_CUSTOM_NAMES.has(entry.name.toLowerCase()) &&
      entry.path.toUpperCase() !== 'INBOX'
  )
}

/**
 * Keeps Chatter and an account's IMAP server in step, both ways:
 *
 * - new messages in the server's Inbox, Sent, Archive, Junk and Trash come
 *   into the matching Chatter folder (new Inbox mail goes through your rules);
 * - read and starred are brought up to date from the server;
 * - a message moved or deleted on the server (by another app) moves or
 *   goes here too.
 *
 * Changes made in Chatter go the other way as they happen (ImapWriter).
 * Each folder's sync starts after the last message the previous one stored
 * (by UID), and starts over if the server renumbered the folder.
 *
 * Runs from the Inbox's refresh button, every few minutes while the app
 * is open or for someone whose iPhone fetches mail while it's closed
 * (PhoneMail), and `node ace mail:sync` (for cron).
 */
export default class MailSyncService {
  /**
   * Syncs one account. Asked again meanwhile (the app and this server's own
   * checks may ask together), the one under way answers both, so a message
   * never comes in twice.
   */
  static sync(account: MailAccount): Promise<SyncResult> {
    if (!account.canFetch) return Promise.resolve({ fetched: 0, error: null })
    const current = running.get(account.id)
    if (current) return current
    const sync = this.syncNow(account).finally(() => running.delete(account.id))
    running.set(account.id, sync)
    return sync
  }

  private static async syncNow(account: MailAccount): Promise<SyncResult> {
    const newest = await PhoneMail.newestInInbox(account.userId)
    const budget = await MailQuota.budget(account.userId)
    let client: ImapFlow | null = null
    let fetched = 0
    try {
      client = await imapClient(account)
      await client.connect()
      const listed = await client.list()
      const mapped = mapFolders(listed)
      for (const [folder, path] of mapped) {
        const row =
          (await MailAccountFolder.query()
            .where('mailAccountId', account.id)
            .where('folder', folder)
            .first()) ?? new MailAccountFolder()
        row.merge({ mailAccountId: account.id, folder, path })
        await row.save()
        fetched += await this.syncFolder(client, account, row, budget)
      }
      // The server's other folders: folders of your own here.
      for (const entry of customFolders(listed, new Set(mapped.values()))) {
        const row = await this.customRow(account, entry.path)
        if (row.ignored) continue
        fetched += await this.syncFolder(client, account, row, budget)
      }
      await client.logout()
      account.lastSyncError = budget.full ? quotaFullError(budget.limit) : null
    } catch (error) {
      logger.warn({ err: error, accountId: account.id }, 'Mail sync failed')
      account.lastSyncError = mailServerProblem(error, 'incoming')
      client?.close()
    }
    account.lastSyncedAt = DateTime.now()
    await account.save()
    if (fetched) PhoneMail.queueArrived(account.userId, newest)
    return { fetched, error: account.lastSyncError }
  }

  /** The row for one of the server's own folders, making the Chatter folder for it the first time. */
  private static async customRow(account: MailAccount, path: string) {
    const existing = await MailAccountFolder.query()
      .where('mailAccountId', account.id)
      .where('path', path)
      .first()
    if (existing && (existing.customFolderId || existing.ignored)) return existing
    const folder = await CustomFolder.firstOrCreate(
      { userId: account.userId, name: path.slice(0, 200) },
      { userId: account.userId, name: path.slice(0, 200) }
    )
    const row = existing ?? new MailAccountFolder()
    row.merge({ mailAccountId: account.id, path, folder: 'custom', customFolderId: folder.id })
    await row.save()
    return row
  }

  /**
   * The last UID from `start` on that fits in what's left of the budget
   * (0: none), asking the server for sizes only, so mail that doesn't fit
   * is never downloaded. Once one message doesn't fit, nothing newer comes
   * in either (in any folder), so nothing is skipped over for good: it all
   * comes in, in order, once there's room.
   */
  private static async lastFitting(client: ImapFlow, start: number, budget: SyncBudget) {
    if (budget.left === Number.POSITIVE_INFINITY) return '*'
    if (budget.full) return 0
    const sizes: { uid: number; size: number }[] = []
    for await (const item of client.fetch(`${start}:*`, { uid: true, size: true }, { uid: true })) {
      if (item.uid >= start) sizes.push({ uid: item.uid, size: item.size ?? 0 })
    }
    let end = 0
    for (const { uid, size } of sizes.sort((a, b) => a.uid - b.uid)) {
      if (size > budget.left) {
        budget.full = true
        break
      }
      budget.left -= size
      end = uid
    }
    return end
  }

  private static async syncFolder(
    client: ImapFlow,
    account: MailAccount,
    row: MailAccountFolder,
    budget: SyncBudget
  ) {
    const lock = await client.getMailboxLock(row.path, { readOnly: true })
    let fetched = 0
    try {
      const mailbox = client.mailbox
      if (!mailbox) return 0
      const validity = Number(mailbox.uidValidity)
      if (row.uidValidity !== validity) {
        // Renumbered: what's here from before no longer matches the server's numbers.
        if (row.uidValidity !== null) {
          await Message.query()
            .where('mailAccountId', account.id)
            .where('imapPath', row.path)
            .update({ imapUid: null, imapPath: null })
        }
        row.uidValidity = validity
        row.lastUid = null
      }

      // What's on the server now (UIDs), to notice messages moved or deleted elsewhere.
      const found = mailbox.exists > 0 ? await client.search({ all: true }, { uid: true }) : []
      const present = new Set<number>((found || []).map(Number))

      const start =
        row.lastUid !== null ? row.lastUid + 1 : Math.max(1, mailbox.uidNext - FIRST_FETCH_LIMIT)
      let last = row.lastUid ?? 0
      const end =
        start < mailbox.uidNext && mailbox.exists > 0
          ? await this.lastFitting(client, start, budget)
          : 0
      if (end) {
        for await (const item of client.fetch(
          `${start}:${end}`,
          { uid: true, source: true, flags: true },
          { uid: true }
        )) {
          // "N:*" always includes the newest message, even an old one.
          if (item.uid < start || (end !== '*' && item.uid > end) || !item.source) continue
          const stored = await storeRawMessage(account.userId, item.source, {
            folder: row.folder,
            customFolderId: row.customFolderId,
            source: 'imap',
            mailAccountId: account.id,
            imapPath: row.path,
            imapUid: item.uid,
            isRead: item.flags?.has('\\Seen') ?? false,
            isStarred: item.flags?.has('\\Flagged') ?? false,
            flagColor: item.flags ? colorFromKeywords(item.flags) : null,
          })
          if (stored) fetched++
          last = Math.max(last, item.uid)
        }
      }
      row.lastUid = last || row.lastUid
      await row.save()

      // Read and starred, and what's gone, for the newest messages kept here.
      const known = await Message.query()
        .where('mailAccountId', account.id)
        .where('imapPath', row.path)
        .whereNotNull('imapUid')
        .orderBy('imapUid', 'desc')
        .limit(FLAG_WINDOW)
      for (const message of known) {
        // Deleted or moved by another app. A move comes back as new mail in its new folder.
        if (!present.has(message.imapUid!)) await message.delete()
      }
      const stillThere = known.filter((message) => present.has(message.imapUid!))
      if (stillThere.length) {
        const byUid = new Map(stillThere.map((message) => [message.imapUid!, message]))
        const range = stillThere.map((message) => message.imapUid).join(',')
        for await (const item of client.fetch(range, { uid: true, flags: true }, { uid: true })) {
          const message = byUid.get(item.uid)
          if (!message || !item.flags) continue
          const isRead = item.flags.has('\\Seen')
          const isStarred = item.flags.has('\\Flagged')
          // A color only when the server keeps one (Apple Mail's keywords); else the one here stays.
          const flagColor = isStarred
            ? (colorFromKeywords(item.flags) ?? message.flagColor ?? 'red')
            : null
          if (
            message.isRead !== isRead ||
            message.isStarred !== isStarred ||
            message.flagColor !== flagColor
          ) {
            message.merge({ isRead, isStarred, flagColor })
            await message.save()
          }
        }
      }
    } finally {
      lock.release()
    }
    return fetched
  }

  /** Every account of one user. */
  static async syncUser(userId: number) {
    const accounts = await MailAccount.query().where('userId', userId).whereNotNull('imapHost')
    let fetched = 0
    const errors: string[] = []
    for (const account of accounts) {
      if (!account.canFetch) continue
      const result = await this.sync(account)
      fetched += result.fetched
      if (result.error) errors.push(`${account.label}: ${result.error}`)
    }
    return { accounts: accounts.filter((a) => a.canFetch).length, fetched, errors }
  }

  /** Every account that can fetch, one after another (for `node ace mail:sync`). */
  static async syncAll() {
    const accounts = await MailAccount.query().whereNotNull('imapHost')
    let fetched = 0
    let failed = 0
    let checked = 0
    for (const account of accounts) {
      if (!account.canFetch) continue
      checked++
      const result = await this.sync(account)
      fetched += result.fetched
      if (result.error) failed++
    }
    return { accounts: checked, fetched, failed }
  }
}
