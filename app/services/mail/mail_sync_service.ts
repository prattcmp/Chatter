import { DateTime } from 'luxon'
import type { ImapFlow, ListResponse } from 'imapflow'
import logger from '@adonisjs/core/services/logger'
import type { Folder } from '#shared/mail/folders'
import { colorFromKeywords } from '#shared/mail/flags'
import MailAccount, { DEFAULT_KEEP_COUNT } from '#models/mail/mail_account'
import MailAccountFolder from '#models/mail/mail_account_folder'
import CustomFolder from '#models/mail/custom_folder'
import Message from '#models/mail/message'
import { mailServerProblem } from '#services/mail/plain_errors'
import { storeRawMessage } from '#services/mail/mail_store'
import { imapClient } from '#services/mail/imap_connection'
import PhoneMail from '#services/mail/phone_mail'
import MailQuota, { quotaFullError, type SyncBudget } from '#services/mail/mail_quota'
import { runInBackground } from '#services/mail/background'

/**
 * Older mail comes in batches per folder, newest first: the first 10, the
 * next 25, then 50 at a time (by how many the folder has here already).
 */
export function backfillBatch(held: number) {
  if (held < 10) return 10
  if (held < 35) return 25
  return 50
}

/** Which folders go first each back-fill round: what people look at most, Junk and Trash last. */
const BACKFILL_ORDER: Folder[] = ['inbox', 'sent', 'archive', 'custom', 'junk', 'trash']

/** Accounts with back-fill rounds queued in the background. */
const backfillQueued = new Set<number>()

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
   * Syncs one account: new mail and changes (catch-up), then one round of
   * older mail (back-fill). The rest of the back-fill goes on in the
   * background, a round at a time. Asked again meanwhile (the app and this
   * server's own checks may ask together), the one under way answers both,
   * so a message never comes in twice.
   */
  static sync(account: MailAccount): Promise<SyncResult> {
    if (!account.canFetch) return Promise.resolve({ fetched: 0, error: null })
    const current = running.get(account.id)
    if (current) return current
    const sync = this.syncNow(account).finally(() => running.delete(account.id))
    running.set(account.id, sync)
    return sync
  }

  /** Whether older mail is still being brought in for an account (for Settings and the Inbox). */
  static backfilling(accountId: number) {
    return backfillQueued.has(accountId)
  }

  private static async syncNow(account: MailAccount): Promise<SyncResult> {
    const newest = await PhoneMail.newestInInbox(account.userId)
    const budget = await MailQuota.budget(account.userId)
    let client: ImapFlow | null = null
    let fetched = 0
    let more = false
    try {
      client = await imapClient(account)
      await client.connect()
      const rows = await this.folderRows(client, account)
      for (const row of rows) fetched += await this.catchUp(client, account, row, budget)
      // New mail may take the account past what it keeps: the oldest go (from Chatter only).
      await this.trimToKeep(account)
      const round = await this.backfillRound(client, account, rows, budget)
      fetched += round.fetched
      more = round.more
      await client.logout()
      account.lastSyncError = budget.full ? quotaFullError(budget.limit) : null
    } catch (error) {
      logger.warn({ err: error, accountId: account.id }, 'Mail sync failed')
      account.lastSyncError = mailServerProblem(error, 'incoming', account)
      client?.close()
    }
    account.lastSyncedAt = DateTime.now()
    await account.save()
    // The phone only refreshes its copy of the Inbox (it says nothing), so any of it counts.
    if (fetched) PhoneMail.queueArrived(account.userId, newest)
    if (more) this.continueBackfill(account.id)
    return { fetched, error: account.lastSyncError }
  }

  /** The account's folders on its server, as rows here (made the first time), in back-fill order. */
  private static async folderRows(client: ImapFlow, account: MailAccount) {
    const listed = await client.list()
    const mapped = mapFolders(listed)
    const rows: MailAccountFolder[] = []
    for (const [folder, path] of mapped) {
      const row =
        (await MailAccountFolder.query()
          .where('mailAccountId', account.id)
          .where('folder', folder)
          .first()) ?? new MailAccountFolder()
      row.merge({ mailAccountId: account.id, folder, path })
      await row.save()
      rows.push(row)
    }
    // The server's other folders: folders of your own here.
    for (const entry of customFolders(listed, new Set(mapped.values()))) {
      const row = await this.customRow(account, entry.path)
      if (!row.ignored) rows.push(row)
    }
    return rows.sort((a, b) => BACKFILL_ORDER.indexOf(a.folder) - BACKFILL_ORDER.indexOf(b.folder))
  }

  /* ------------------------------- Back-fill ------------------------------- */

  /**
   * One round of older mail: each folder (Inbox first, Junk and Trash last)
   * brings in its next batch, newest first: its first 10, then the next 25,
   * then 50 at a time (backfillBatch). Until the account keeps what it
   * should (keepCount, across its folders), the synced-mail cap is reached,
   * or nothing older is left. `more`: another round would bring more.
   */
  private static async backfillRound(
    client: ImapFlow,
    account: MailAccount,
    rows: MailAccountFolder[],
    budget: SyncBudget
  ) {
    let fetched = 0
    let more = false
    for (const row of rows) {
      if (row.backfilled || row.oldestUid === null || budget.full) continue
      const left = await this.leftToKeep(account)
      if (left <= 0) return { fetched, more: false }
      const held = await Message.query()
        .where('mailAccountId', account.id)
        .where('imapPath', row.path)
        .count('* as n')
        .first()
      const batch = Math.min(backfillBatch(Number(held?.$extras.n ?? 0)), left)
      const got = await this.backfillFolder(client, account, row, batch, budget)
      fetched += got
      if (!row.backfilled && !budget.full) more = true
    }
    return { fetched, more: more && (await this.leftToKeep(account)) > 0 }
  }

  /** Brings in up to `batch` of a folder's messages below its cursor, newest first. */
  private static async backfillFolder(
    client: ImapFlow,
    account: MailAccount,
    row: MailAccountFolder,
    batch: number,
    budget: SyncBudget
  ) {
    const lock = await client.getMailboxLock(row.path, { readOnly: true })
    let fetched = 0
    try {
      const uids = await this.olderUids(client, row.oldestUid!, batch)
      if (!uids.length) {
        row.backfilled = true
        await row.save()
        return 0
      }
      // Only what fits in the cap, newest first (sizes asked first, nothing more downloaded).
      const taken: number[] = []
      if (budget.left === Number.POSITIVE_INFINITY) taken.push(...uids)
      else {
        const sizes = new Map<number, number>()
        for await (const item of client.fetch(
          uids.join(','),
          { uid: true, size: true },
          { uid: true }
        )) {
          sizes.set(item.uid, item.size ?? 0)
        }
        for (const uid of uids) {
          const size = sizes.get(uid) ?? 0
          if (size > budget.left) {
            budget.full = true
            break
          }
          budget.left -= size
          taken.push(uid)
        }
      }
      if (!taken.length) return 0
      for await (const item of client.fetch(
        taken.join(','),
        { uid: true, source: true, flags: true },
        { uid: true }
      )) {
        if (!item.source) continue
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
          history: true,
        })
        if (stored) fetched++
      }
      row.oldestUid = Math.min(...taken)
      if (row.oldestUid <= 1) row.backfilled = true
      await row.save()
    } finally {
      lock.release()
    }
    return fetched
  }

  /**
   * The `count` highest UIDs below `below` that the folder has, newest
   * first. Asked in widening ranges, so gaps in the numbering (UIDs of
   * messages long gone) don't shrink a batch, and a huge folder is never
   * listed whole.
   */
  private static async olderUids(client: ImapFlow, below: number, count: number) {
    const found: number[] = []
    let top = below - 1
    let width = Math.max(count * 4, 100)
    while (top >= 1 && found.length < count) {
      const bottom = Math.max(1, top - width + 1)
      const uids = await client.search({ uid: `${bottom}:${top}` }, { uid: true })
      // Refused (a busy server), which isn't the same as nothing older there.
      if (!uids) throw new Error('The server refused to list older messages.')
      const inRange = uids.map(Number).filter((uid) => uid >= bottom && uid <= top)
      found.push(...inRange.sort((a, b) => b - a))
      top = bottom - 1
      width *= 4
    }
    return found.slice(0, count)
  }

  /** How many more messages the account may keep (Infinity: all). */
  private static async leftToKeep(account: MailAccount) {
    // Not loaded from the database yet (made in code): the default, as the column's.
    const keep = account.keepCount === undefined ? DEFAULT_KEEP_COUNT : account.keepCount
    if (keep === null) return Number.POSITIVE_INFINITY
    return keep - (await this.kept(account.id))
  }

  /** Messages kept for an account from its server. */
  static async kept(accountId: number) {
    const row = await Message.query()
      .where('mailAccountId', accountId)
      .where('source', 'imap')
      .count('* as n')
      .first()
    return Number(row?.$extras.n ?? 0)
  }

  /**
   * Keeps an account to what it should keep: the oldest go, from Chatter
   * only (they stay on the mail server). Each folder's cursor moves up to
   * what's left, so they come back if the account may keep more later.
   */
  static async trimToKeep(account: MailAccount) {
    // All, or not loaded yet (made in code, so nothing to trim): nothing goes.
    if (account.keepCount === null || account.keepCount === undefined) return 0
    const extra = (await this.kept(account.id)) - account.keepCount
    if (extra <= 0) return 0
    const oldest = await Message.query()
      .where('mailAccountId', account.id)
      .where('source', 'imap')
      .orderBy('date', 'asc')
      .orderBy('id', 'asc')
      .limit(extra)
    const paths = new Set(oldest.map((message) => message.imapPath).filter(Boolean) as string[])
    for (const message of oldest) await message.delete()
    for (const path of paths) {
      const row = await MailAccountFolder.query()
        .where('mailAccountId', account.id)
        .where('path', path)
        .first()
      if (!row) continue
      const lowest = await Message.query()
        .where('mailAccountId', account.id)
        .where('imapPath', path)
        .whereNotNull('imapUid')
        .min('imap_uid as uid')
        .first()
      const uid = lowest?.$extras.uid
      row.oldestUid = uid === null || uid === undefined ? (row.lastUid ?? 0) + 1 : Number(uid)
      row.backfilled = false
      await row.save()
    }
    return oldest.length
  }

  /**
   * More rounds in the background, one job each, so other mail work (rules,
   * changes going back to the server) runs between them.
   */
  static continueBackfill(accountId: number) {
    if (backfillQueued.has(accountId)) return
    backfillQueued.add(accountId)
    const next = () =>
      runInBackground(`older mail for account ${accountId}`, async () => {
        let more = false
        try {
          more = await this.backfillOnce(accountId)
        } finally {
          if (more) next()
          else backfillQueued.delete(accountId)
        }
      })
    next()
  }

  /** One background round; true when there's more to bring in. */
  private static async backfillOnce(accountId: number) {
    const account = await MailAccount.find(accountId)
    if (!account || !account.canFetch) return false
    // A sync under way does its own round; the next one carries on after it.
    await running.get(accountId)?.catch(() => undefined)
    const budget = await MailQuota.budget(account.userId)
    let client: ImapFlow | null = null
    try {
      client = await imapClient(account)
      await client.connect()
      const rows = await MailAccountFolder.query()
        .where('mailAccountId', account.id)
        .where('ignored', false)
      rows.sort((a, b) => BACKFILL_ORDER.indexOf(a.folder) - BACKFILL_ORDER.indexOf(b.folder))
      const round = await this.backfillRound(client, account, rows, budget)
      await client.logout()
      account.lastSyncError = budget.full ? quotaFullError(budget.limit) : null
      await account.save()
      return round.more && round.fetched > 0
    } catch (error) {
      logger.warn({ err: error, accountId }, 'Bringing in older mail failed')
      account.lastSyncError = mailServerProblem(error, 'incoming', account)
      await account.save()
      client?.close()
      return false
    }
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

  /**
   * One folder's new mail (above its last UID), and read, starred and gone
   * for the newest messages kept here. A folder seen for the first time
   * brings nothing here: back-fill brings its history, newest first.
   */
  private static async catchUp(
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
      if (row.lastUid === null) {
        // New to Chatter: new mail from here on; back-fill goes back from here.
        row.lastUid = Math.max(0, mailbox.uidNext - 1)
        row.oldestUid = mailbox.uidNext
        row.backfilled = mailbox.exists === 0
        await row.save()
        return 0
      }
      row.oldestUid ??= row.lastUid + 1

      const start = row.lastUid + 1
      let last = row.lastUid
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
      if (!known.length) return fetched
      // What's on the server now, from the oldest of those up: never the whole
      // folder (a big mailbox's list of every message is slow to come).
      const lowest = Math.min(...known.map((message) => message.imapUid!))
      const found = await client.search({ uid: `${lowest}:*` }, { uid: true })
      // Refused (a busy server), which isn't the same as everything being gone.
      if (!found) return fetched
      const present = new Set<number>(found.map(Number))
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
