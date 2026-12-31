import { DateTime } from 'luxon'
import type { FetchMessageObject, ImapFlow } from 'imapflow'
import logger from '@adonisjs/core/services/logger'
import { colorFromKeywords } from '#shared/mail/flags'
import {
  BACKFILL_ORDER,
  FLAG_WINDOW,
  backfillBatch,
  customFolders,
  type Listed,
  listFor,
  mapFolders,
} from '#shared/mail/server_folders'
import MailAccount, { DEFAULT_KEEP_COUNT } from '#models/mail/mail_account'
import MailAccountFolder from '#models/mail/mail_account_folder'
import CustomFolder from '#models/mail/custom_folder'
import Message from '#models/mail/message'
import { mailServerProblem } from '#services/mail/plain_errors'
import ProtonMail from '#services/mail/proton_mail/proton_mail_service'
import ProtonFolders, {
  isProton,
  isProtonContainer,
  protonKind,
} from '#services/mail/proton_mail/proton_folders'
import { storeRawMessage } from '#services/mail/mail_store'
import { assertConnected, imapClient } from '#services/mail/imap_connection'
import PhoneMail from '#services/mail/phone_mail'
import MailQuota, { quotaFullError, type SyncBudget } from '#services/mail/mail_quota'
import { runInBackground } from '#services/mail/background'

/** Accounts with back-fill rounds queued in the background. */
const backfillQueued = new Set<number>()

export type SyncResult = { fetched: number; error: string | null }

/** `more`: the rest of it (other folders, older mail) is still under way. */
export type InboxResult = SyncResult & { more: boolean }

/** Someone who waits for the Inbox, and for the list they have open ("sent", "folder-3"). */
type Waiting = { open: string | null; answer: (result: InboxResult) => void }

/** A sync under way. `waiting`: who asked since it last looked. */
type Running = { whole: Promise<SyncResult>; waiting: Waiting[] }

/** Syncs under way, by account id. */
const running = new Map<number, Running>()

/** Accounts of one person synced at the same time. */
const AT_ONCE = 4

/** What each person's syncs are filing now, by user id. */
const filing = new Map<number, Promise<unknown>>()

/**
 * One at a time for each person: their accounts sync side by side, and mail
 * that reaches two of them, or a folder both have, still comes in once.
 */
function inTurn<T>(userId: number, work: () => Promise<T>): Promise<T> {
  const next = (filing.get(userId) ?? Promise.resolve()).then(work)
  const settled: Promise<void> = next
    .catch(() => undefined)
    .then(() => {
      if (filing.get(userId) === settled) filing.delete(userId)
    })
  filing.set(userId, settled)
  return next
}

/** Proton Mail accounts that keep all they may: Bridge bringing in more changes nothing here. */
const atKeep = new Set<number>()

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
 * The Inbox comes first, and whoever waits for it hears as soon as it's done
 * (`syncInbox`), not after every other folder.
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
    return this.start(account).whole
  }

  /** The sync under way for an account, or a new one. */
  private static start(account: MailAccount) {
    const current = running.get(account.id)
    if (current) return current
    const waiting: Running['waiting'] = []
    const whole = this.syncNow(account, waiting).then(
      (result) => {
        running.delete(account.id)
        // Asked for after the last look, as the sync was ending: that takes a new one.
        for (const { open, answer } of waiting) void this.syncInbox(account, open).then(answer)
        return result
      },
      (error) => {
        running.delete(account.id)
        const failed = { fetched: 0, error: this.problem(error, account), more: false }
        for (const { answer } of waiting) answer(failed)
        throw error
      }
    )
    const started = { whole, waiting }
    running.set(account.id, started)
    return started
  }

  /**
   * Syncs one account, and answers once its Inbox is up to date, and the folder
   * of the list that's `open`. The rest goes on by itself. If a sync is under way
   * and past those, it looks there again before its next folder.
   */
  static syncInbox(account: MailAccount, open: string | null = null): Promise<InboxResult> {
    if (!account.canFetch) return Promise.resolve({ fetched: 0, error: null, more: false })
    const { whole, waiting } = this.start(account)
    // Nobody may be waiting for the rest.
    whole.catch((error) => logger.warn({ err: error, accountId: account.id }, 'Mail sync failed'))
    return new Promise((answer) => waiting.push({ open, answer }))
  }

  /** Once whatever is syncing an account now is done. */
  static async settled(accountId: number) {
    await running.get(accountId)?.whole.catch(() => undefined)
  }

  static syncing(accountId: number) {
    return running.has(accountId)
  }

  /** Whether older mail is still being brought in for an account (for Settings and the Inbox). */
  static backfilling(accountId: number) {
    return backfillQueued.has(accountId)
  }

  /** The same, or Proton Mail Bridge is still getting the mailbox itself. */
  static comingIn(account: MailAccount) {
    if (this.backfilling(account.id)) return true
    return ProtonMail.bringingIn(account) !== null && !atKeep.has(account.id)
  }

  private static async syncNow(
    account: MailAccount,
    waiting: Running['waiting']
  ): Promise<SyncResult> {
    let client: ImapFlow | null = null
    let fetched = 0
    let more = false
    let newest = 0
    try {
      newest = await PhoneMail.newestInInbox(account.userId)
      const budget = await MailQuota.budget(account.userId)
      client = await imapClient(account)
      await client.connect()
      const connection = client
      let rows = await MailAccountFolder.query()
        .where('mailAccountId', account.id)
        .where('ignored', false)
      const looked = new Set<string>()
      /** The Inbox, then what those who wait have open. */
      const lookFirst = async () => {
        const inbox = rows.find((row) => row.folder === 'inbox')
        if (!inbox) return
        // Whoever asks from here on may have mail that this look misses.
        const asked = waiting.splice(0)
        try {
          const open = new Set(asked.map((one) => one.open))
          let got = 0
          for (const row of [
            inbox,
            ...rows.filter((one) => one !== inbox && open.has(listFor(one))),
          ]) {
            // Still open from the last look, it would only say what was there then.
            if (connection.mailbox && connection.mailbox.path === row.path) {
              await connection.mailboxClose()
            }
            got += await this.catchUp(connection, account, row, budget)
            // Cut off, some of what was asked only looks refused.
            assertConnected(connection)
            looked.add(row.path)
          }
          fetched += got
          const error = budget.full ? quotaFullError(budget.limit) : null
          for (const { answer } of asked) answer({ fetched: got, error, more: true })
        } catch (error) {
          // They hear why, with the rest.
          waiting.unshift(...asked)
          throw error
        }
      }
      /** Between two folders: someone who asked meanwhile doesn't wait for the others. */
      const asked = async () => {
        if (waiting.length) await lookFirst()
      }
      await lookFirst()
      const listed = await client.list()
      rows = await inTurn(account.userId, () => this.rowsFor(account, listed))
      if (!looked.size) await lookFirst()
      for (const row of rows) {
        await asked()
        if (looked.has(row.path)) continue
        fetched += await this.catchUp(client, account, row, budget)
      }
      // Bridge had all of it before this catch-up: from now on, all that comes is new.
      if (account.bridgeSince && ProtonMail.broughtIn(account)) account.bridgeSince = null
      // New mail may take the account past what it keeps: the oldest go (from Chatter only).
      await this.trimToKeep(account)
      const round = await this.backfillRound(client, account, rows, budget, asked)
      fetched += round.fetched
      more = round.more
      // Proton's labels, on what's here now (ProtonFolders).
      if (isProton(account)) await ProtonFolders.syncLabels(client, account, listed)
      if (account.bridgeUserId) {
        if ((await this.leftToKeep(account)) <= 0) atKeep.add(account.id)
        else atKeep.delete(account.id)
      }
      await asked()
      assertConnected(client)
      await client.logout()
      account.lastSyncError = budget.full ? quotaFullError(budget.limit) : null
    } catch (error) {
      logger.warn({ err: error, accountId: account.id }, 'Mail sync failed')
      account.lastSyncError = this.problem(error, account)
      client?.close()
      const failed = { fetched: 0, error: account.lastSyncError, more: false }
      for (const { answer } of waiting.splice(0)) answer(failed)
    }
    account.lastSyncedAt = DateTime.now()
    await account.save()
    // The phone only refreshes its copy of the Inbox (it says nothing), so any of it counts.
    if (fetched) PhoneMail.queueArrived(account.userId, newest)
    if (more) this.continueBackfill(account.id)
    return { fetched, error: account.lastSyncError }
  }

  /** Why it couldn't be fetched. Not while Bridge is busy bringing in the mailbox: it's only slow then. */
  private static problem(error: unknown, account: MailAccount) {
    const signedOut = (error as { authenticationFailed?: boolean }).authenticationFailed
    if (!signedOut && ProtonMail.bringingIn(account)) return null
    return mailServerProblem(error, 'incoming', account)
  }

  /**
   * The account's folders on its server, as rows here (made the first time),
   * in back-fill order. Proton's labels aren't folders here (ProtonFolders).
   */
  static async rowsFor(account: MailAccount, listed: Listed[]) {
    const proton = isProton(account)
    if (proton) await ProtonFolders.tidy(account)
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
      const kind = proton ? protonKind(entry.path) : null
      if (kind?.kind === 'label' || (proton && isProtonContainer(entry.path))) continue
      const row = await this.customRow(account, entry.path, kind?.name)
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
   *
   * Numbers on a mail server go up as mail comes, so older mail is below. Not
   * in Proton Mail Bridge: it fills a mailbox newest first, for hours, and new
   * mail gets its numbers in between. There, history goes up from 1, and is
   * told from new mail by its date (`bridgeSince`).
   */
  private static async backfillRound(
    client: ImapFlow,
    account: MailAccount,
    rows: MailAccountFolder[],
    budget: SyncBudget,
    between: () => Promise<void> = async () => undefined
  ) {
    let fetched = 0
    let more = false
    for (const row of rows) {
      if (row.backfilled || row.oldestUid === null || budget.full) continue
      await between()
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
      const upward = Boolean(account.bridgeUserId)
      const uids = upward
        ? await this.laterUids(client, account, row, batch)
        : await this.olderUids(client, row.oldestUid!, batch)
      if (!uids.length) {
        if (upward) row.oldestUid = (row.lastUid ?? 0) + 1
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
        if (await this.file(account, row, item, { history: true })) fetched++
      }
      row.oldestUid = upward ? Math.max(...taken) + 1 : Math.min(...taken)
      if (!upward && row.oldestUid <= 1) row.backfilled = true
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

  /**
   * Proton Mail Bridge: the next `count` UIDs from the folder's cursor up,
   * which is newest first, that aren't here yet (new mail in between is).
   */
  private static async laterUids(
    client: ImapFlow,
    account: MailAccount,
    row: MailAccountFolder,
    count: number
  ) {
    const found: number[] = []
    const last = row.lastUid ?? 0
    let bottom = row.oldestUid!
    let width = Math.max(count * 2, 100)
    while (bottom <= last && found.length < count) {
      const top = Math.min(last, bottom + width - 1)
      const uids = await client.search({ uid: `${bottom}:${top}` }, { uid: true })
      if (!uids) throw new Error('Bridge refused to list its messages.')
      const here = await Message.query()
        .where('mailAccountId', account.id)
        .where('imapPath', row.path)
        .whereBetween('imapUid', [bottom, top])
        .select('imapUid')
      const held = new Set(here.map((message) => message.imapUid))
      const inRange = uids.map(Number).filter((uid) => uid >= bottom && uid <= top)
      found.push(...inRange.filter((uid) => !held.has(uid)).sort((a, b) => a - b))
      bottom = top + 1
      // Not so many that asking what's here gets slow.
      width = Math.min(width * 4, 20_000)
    }
    return found.slice(0, count)
  }

  /**
   * Proton Mail Bridge: what's new from `start` on. The rest there is history
   * that Bridge brought in meanwhile, which the back-fill takes.
   */
  private static async newInBridge(
    client: ImapFlow,
    account: MailAccount,
    row: MailAccountFolder,
    start: number,
    budget: SyncBudget
  ) {
    // None: Bridge has the whole mailbox, so whatever gets a new number is new
    // here, also a message moved to another folder, which keeps its old date.
    const since = account.bridgeSince?.minus({ minutes: 5 }).toMillis() ?? null
    const fresh: { uid: number; size: number }[] = []
    let last = row.lastUid!
    const ask = { uid: true, size: true, internalDate: true }
    for await (const item of client.fetch(`${start}:*`, ask, { uid: true })) {
      if (item.uid < start) continue
      last = Math.max(last, item.uid)
      if (since !== null && new Date(item.internalDate ?? 0).getTime() < since) {
        row.backfilled = false
      } else fresh.push({ uid: item.uid, size: item.size ?? 0 })
    }
    const uids: number[] = []
    for (const { uid, size } of fresh.sort((a, b) => a.uid - b.uid)) {
      // No room: on from here once there is.
      if (budget.full || size > budget.left) {
        budget.full = true
        return { uids, last: uid - 1 }
      }
      budget.left -= size
      uids.push(uid)
    }
    return { uids, last }
  }

  /** Files a message that came from one of the account's folders. Null: it was here already. */
  private static file(
    account: MailAccount,
    row: MailAccountFolder,
    { uid, source, flags }: FetchMessageObject,
    options: { history?: boolean } = {}
  ) {
    return inTurn(account.userId, () =>
      storeRawMessage(account.userId, source!, {
        folder: row.folder,
        customFolderId: row.customFolderId,
        source: 'imap',
        mailAccountId: account.id,
        imapPath: row.path,
        imapUid: uid,
        isRead: flags?.has('\\Seen') ?? false,
        isStarred: flags?.has('\\Flagged') ?? false,
        flagColor: flags ? colorFromKeywords(flags) : null,
        ...options,
      })
    )
  }

  /** How many more messages the account may keep (Infinity: all). */
  static async leftToKeep(account: MailAccount) {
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
    const gone = oldest.map(({ imapPath, imapUid }) => ({ path: imapPath, uid: imapUid }))
    for (const message of oldest) await message.delete()
    for (const path of paths) {
      const row = await MailAccountFolder.query()
        .where('mailAccountId', account.id)
        .where('path', path)
        .first()
      if (!row) continue
      if (account.bridgeUserId) {
        // Upward: back to the first of them.
        // A loop, not Math.min(...uids): a big trim has more than a call takes.
        let lowest = row.oldestUid ?? 1
        for (const { path: at, uid } of gone) if (at === path && uid && uid < lowest) lowest = uid
        row.oldestUid = lowest
        row.backfilled = false
        await row.save()
        continue
      }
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
    await running.get(accountId)?.whole.catch(() => undefined)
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
      assertConnected(client)
      await client.logout()
      account.lastSyncError = budget.full ? quotaFullError(budget.limit) : null
      await account.save()
      return round.more && round.fetched > 0
    } catch (error) {
      logger.warn({ err: error, accountId }, 'Bringing in older mail failed')
      account.lastSyncError = this.problem(error, account)
      await account.save()
      client?.close()
      return false
    }
  }

  /**
   * The row for one of the server's own folders, making the Chatter folder for
   * it the first time: under `name`, or its path ("Folders/Work" is "Work").
   */
  private static async customRow(account: MailAccount, path: string, name = path) {
    const existing = await MailAccountFolder.query()
      .where('mailAccountId', account.id)
      .where('path', path)
      .first()
    if (existing && (existing.customFolderId || existing.ignored)) return existing
    const folder = await CustomFolder.firstOrCreate(
      { userId: account.userId, name: name.slice(0, 200) },
      { userId: account.userId, name: name.slice(0, 200) }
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
        row.oldestUid = account.bridgeUserId ? 1 : mailbox.uidNext
        row.backfilled = mailbox.exists === 0
        await row.save()
        return 0
      }
      row.oldestUid ??= account.bridgeUserId ? 1 : row.lastUid + 1

      const start = row.lastUid + 1
      let last = row.lastUid
      const any = start < mailbox.uidNext && mailbox.exists > 0
      const bridge =
        any && account.bridgeUserId
          ? await this.newInBridge(client, account, row, start, budget)
          : null
      const end = any && !bridge ? await this.lastFitting(client, start, budget) : 0
      if (end || bridge?.uids.length) {
        for await (const item of client.fetch(
          bridge ? bridge.uids.join(',') : `${start}:${end}`,
          { uid: true, source: true, flags: true },
          { uid: true }
        )) {
          // "N:*" always includes the newest message, even an old one.
          if (item.uid < start || (!bridge && end !== '*' && item.uid > end)) continue
          if (!item.source) continue
          if (await this.file(account, row, item)) fetched++
          last = Math.max(last, item.uid)
        }
      }
      row.lastUid = bridge?.last ?? (last || row.lastUid)
      await row.save()

      // Read and starred, and what's gone, for the newest messages kept here.
      const known = await Message.query()
        .where('mailAccountId', account.id)
        .where('imapPath', row.path)
        .whereNotNull('imapUid')
        .orderBy(account.bridgeUserId ? 'date' : 'imapUid', 'desc')
        .limit(FLAG_WINDOW)
      if (!known.length) return fetched
      // What's on the server now, from the oldest of those up: never the whole
      // folder (a big mailbox's list of every message is slow to come).
      const numbers = known.map((message) => message.imapUid!)
      const asked = account.bridgeUserId ? numbers.join(',') : `${Math.min(...numbers)}:*`
      const found = await client.search({ uid: asked }, { uid: true })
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

  /**
   * Every account of one user, a few at a time, so a slow mail server doesn't
   * hold up the others. `inbox`: answers once their Inboxes are up to date, and
   * the list that's `open`.
   */
  static async syncUser(
    userId: number,
    { inbox = false, open = null }: { inbox?: boolean; open?: string | null } = {}
  ) {
    const accounts = await this.fetching(userId)
    const results: { account: MailAccount; result: SyncResult & { more?: boolean } }[] = []
    let next = 0
    const worker = async () => {
      while (next < accounts.length) {
        const at = next++
        const account = accounts[at]
        const result = await (inbox ? this.syncInbox(account, open) : this.sync(account))
        results[at] = { account, result }
      }
    }
    await Promise.all(Array.from({ length: AT_ONCE }, worker))
    return this.summary(results)
  }

  /**
   * What's still under way for one user, once it's done, or after `waitMs`
   * (`more`: there's still some then). Starts nothing.
   */
  static async restOf(userId: number, waitMs: number) {
    const accounts = await this.fetching(userId)
    const results = accounts.flatMap((account) => {
      const whole = running.get(account.id)?.whole
      return whole ? [whole.then((result) => ({ account, result }))] : []
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), waitMs)
    })
    const done = await Promise.race([Promise.all(results), late])
    clearTimeout(timer)
    return done
      ? this.summary(done)
      : { accounts: results.length, fetched: 0, errors: [], more: true }
  }

  private static async fetching(userId: number) {
    const accounts = await MailAccount.query().where('userId', userId).whereNotNull('imapHost')
    return accounts.filter((account) => account.canFetch)
  }

  private static summary(
    results: { account: MailAccount; result: SyncResult & { more?: boolean } }[]
  ) {
    return {
      accounts: results.length,
      fetched: results.reduce((sum, { result }) => sum + result.fetched, 0),
      errors: results.flatMap(({ account, result }) =>
        result.error ? `${account.label}: ${result.error}` : []
      ),
      more: results.some(({ result }) => result.more),
    }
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
