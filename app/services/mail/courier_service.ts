import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import {
  LEASE_SECONDS,
  type CourierChange,
  type CourierFolder,
  type CourierStart,
  type Cursor,
  type InboxMessage,
  type InboxUpload,
  type KnownMessage,
  type Marks,
  type SealedUpload,
  type Stored,
  type WebsiteChange,
  type WebsiteStart,
} from '#shared/mail/courier'
import { FLAG_WINDOW, type Listed } from '#shared/mail/server_folders'
import Attachment from '#models/mail/attachment'
import CustomFolder from '#models/mail/custom_folder'
import MailAccount from '#models/mail/mail_account'
import MailAccountFolder from '#models/mail/mail_account_folder'
import type MailDevice from '#models/mail/mail_device'
import Message from '#models/mail/message'
import Rule from '#models/mail/rule'
import { sqlTime, transact } from '#services/database'
import ImapWriter from '#services/mail/imap_writer'
import MailQuota from '#services/mail/mail_quota'
import MailSeal from '#services/mail/mail_seal'
import MailSyncService from '#services/mail/mail_sync_service'
import SealedOutbox from '#services/mail/sealed_outbox'
import RulesService from '#services/mail/rules_service'

/** Changes handed out at a time. */
const CHANGES_AT_ONCE = 200

/** Where a message came from: one of the mailbox's folders. */
type Place = Pick<MailAccountFolder, 'path' | 'folder' | 'customFolderId'>
const INBOX: Place = { path: 'INBOX', folder: 'inbox', customFolderId: null }

/** `uid`: null from the website, which knows none. */
type StoredUpload = Omit<SealedUpload, 'uid'> & { uid: number | null }

/** What a device is told, in words, when it can't go on. */
export class CourierError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string
  ) {
    super(message)
  }
}

/**
 * Mailboxes that people's own devices fetch (shared/mail/courier.ts). This
 * server keeps what the devices need to share the work: how far each folder
 * was synced, the changes still to be made on the mail server, and the
 * messages, sealed on the device before they came here.
 *
 * One device at a time has a mailbox, for as long as it's heard from
 * (LEASE_SECONDS), so two don't bring in the same mail.
 */
export default class CourierService {
  /** The device's mailbox, still its own. Every call says it's still at work. */
  static async account(device: MailDevice, id: number) {
    const account = await MailAccount.query()
      .where('id', id)
      .where('userId', device.userId)
      .where('fetchedBy', 'devices')
      .first()
    if (!account) throw new CourierError('That mailbox is gone.', 404, 'E_MAILBOX_GONE')
    return account
  }

  /** Takes a mailbox on, unless another device has it. */
  static async take(device: MailDevice, account: MailAccount) {
    const now = DateTime.now()
    const taken = await db
      .from('mail_accounts')
      .where('id', account.id)
      .where((free) =>
        free
          .whereNull('courier_until')
          .orWhere('courier_until', '<', sqlTime(now))
          .orWhere('courier_id', device.id)
      )
      .update({
        courier_id: device.id,
        courier_until: sqlTime(now.plus({ seconds: LEASE_SECONDS })),
      })
    if (!Number(Array.isArray(taken) ? taken[0] : taken)) {
      throw new CourierError('Another device is fetching this mailbox.', 409, 'E_MAILBOX_BUSY')
    }
  }

  static async begin(device: MailDevice, account: MailAccount): Promise<CourierStart> {
    await this.take(device, account)
    return {
      changes: await this.changes(account),
      ...(await this.terms(account)),
    }
  }

  /** What a device goes by when it brings mail in. */
  private static async terms(account: MailAccount): Promise<Omit<CourierStart, 'changes'>> {
    const rules = await Rule.query()
      .where('userId', account.userId)
      .where('enabled', true)
      .orderBy('position')
      .orderBy('id')
    return {
      rules: rules.map(({ id, match, conditions, stopProcessing }) => ({
        id,
        match,
        conditions,
        stopProcessing,
      })),
      room: await this.room(account),
    }
  }

  static async beginWebsite(device: MailDevice, account: MailAccount): Promise<WebsiteStart> {
    await this.take(device, account)
    return {
      changes: await this.websiteChanges(account),
      ...(await this.terms(account)),
      since: account.createdAt.toISO()!,
    }
  }

  private static async room(account: MailAccount) {
    const finite = (value: number) => (value === Number.POSITIVE_INFINITY ? null : value)
    const { left } = await MailQuota.budget(account.userId)
    return {
      messages: finite(await MailSyncService.leftToKeep(account)),
      bytes: finite(left),
    }
  }

  /** Done for now: another device may have it. */
  static async end(device: MailDevice, account: MailAccount, problem: string | null) {
    await MailSyncService.trimToKeep(account)
    await MailAccount.query()
      .where('id', account.id)
      .update({
        lastSyncedAt: sqlTime(DateTime.now()),
        lastSyncError: problem?.slice(0, 500) ?? null,
      })
    await db
      .from('mail_accounts')
      .where('id', account.id)
      .where('courier_id', device.id)
      .update({ courier_id: null, courier_until: null })
  }

  /* --------------------------------- Folders -------------------------------- */

  /** The mailbox's folders, as its mail server lists them now, and how far each one is. */
  static async folders(account: MailAccount, listed: Listed[]): Promise<CourierFolder[]> {
    const rows = await MailSyncService.rowsFor(account, listed)
    const counts = await db
      .from('mail_messages')
      .where('mail_account_id', account.id)
      .groupBy('imap_path')
      .select('imap_path')
      .count('* as n')
    const held = new Map(counts.map((row) => [row.imap_path, Number(row.n)]))
    return rows.map((row) => ({
      id: row.id,
      path: row.path,
      folder: row.folder,
      uidValidity: row.uidValidity ?? null,
      lastUid: row.lastUid ?? null,
      oldestUid: row.oldestUid ?? null,
      backfilled: Boolean(row.backfilled),
      held: held.get(row.path) ?? 0,
    }))
  }

  static async folder(account: MailAccount, id: number) {
    const row = await MailAccountFolder.query()
      .where('id', id)
      .where('mailAccountId', account.id)
      .first()
    if (!row) throw new CourierError('That folder is gone.', 404, 'E_FOLDER_GONE')
    return row
  }

  /** How far a folder is now. A server that renumbered it starts it over. */
  static async moveCursor(account: MailAccount, row: MailAccountFolder, cursor: Cursor) {
    if (row.uidValidity !== null && row.uidValidity !== cursor.uidValidity) {
      await Message.query()
        .where('mailAccountId', account.id)
        .where('imapPath', row.path)
        .update({ imapUid: null, imapPath: null })
      await db
        .from('mail_changes')
        .where('mail_account_id', account.id)
        .where('imap_path', row.path)
        .delete()
    }
    await row.merge(cursor).save()
  }

  /** The newest messages kept from a folder, to compare with what's there now. */
  static async known(account: MailAccount, row: MailAccountFolder): Promise<KnownMessage[]> {
    const messages = await Message.query()
      .where('mailAccountId', account.id)
      .where('imapPath', row.path)
      .whereNotNull('imapUid')
      .orderBy('imapUid', 'desc')
      .limit(FLAG_WINDOW)
    const waiting = await db
      .from('mail_changes')
      .where('mail_account_id', account.id)
      .whereNotNull('message_id')
      .select('message_id')
    // What was changed here counts until the mail server has heard of it.
    const changing = new Set(waiting.map((change) => Number(change.message_id)))
    return messages
      .filter((message) => !changing.has(message.id))
      .map((message) => ({
        id: message.id,
        uid: message.imapUid!,
        isRead: message.isRead,
        isStarred: message.isStarred,
        flagColor: message.flagColor ?? null,
      }))
  }

  /** What another mail app did: marked messages, and ones that are gone from the folder. */
  static async seen(
    account: MailAccount,
    row: MailAccountFolder,
    changed: (Marks & { id: number })[],
    gone: number[]
  ) {
    const marks = new Map(changed.map((message) => [message.id, message]))
    const messages = await Message.query()
      .where('mailAccountId', account.id)
      .where('imapPath', row.path)
      .whereIn('id', [...marks.keys(), ...gone])
    for (const message of messages) {
      const now = marks.get(message.id)
      if (now) {
        const { isRead, isStarred, flagColor } = now
        await message.merge({ isRead, isStarred, flagColor }).save()
      } else await message.delete()
    }
  }

  /* -------------------------------- Messages -------------------------------- */

  /**
   * Files a message a device fetched and sealed. One that's here already isn't
   * added again: what comes back then says which of its files never arrived.
   */
  static async store(account: MailAccount, row: Place, upload: StoredUpload): Promise<Stored> {
    const seals = [upload.seal, ...upload.files.map((file) => file.seal)]
    if (!(await MailSeal.sealedToOwn(account.userId, seals))) {
      throw new CourierError('Your encryption keys changed.', 409, 'E_MAIL_KEYS')
    }

    const existing = await this.existing(account, row, upload)
    if (existing) return existing

    const { message, muted } = await transact(async (trx) => {
      const thread = upload.threadKey
        ? await Message.query({ client: trx })
            .where('userId', account.userId)
            .where('threadKey', upload.threadKey)
            .where('isMuted', true)
            .first()
        : null
      const skipsInbox = Boolean(thread) && row.folder === 'inbox'
      const added = MailSeal.accept(new Message()).useTransaction(trx)
      added.fill({
        userId: account.userId,
        folder: skipsInbox ? 'archive' : row.folder,
        customFolderId: row.folder === 'custom' ? row.customFolderId : null,
        source: 'imap',
        mailAccountId: account.id,
        imapPath: row.path,
        imapUid: upload.uid,
        rawSize: upload.size,
        ...upload.marks,
        isMuted: Boolean(thread),
        date: upload.date ? DateTime.fromISO(upload.date) : DateTime.now(),
        messageId: upload.messageId,
        threadKey: upload.threadKey,
        sealKey: upload.seal.key,
        sealSalt: upload.seal.salt,
        sealedHead: upload.head,
        sealedText: upload.text,
        sealedBody: upload.body,
        // Sealed (MailSeal.sealedRow): nothing of it is written as it is.
        to: [],
        cc: [],
        bcc: [],
        replyTo: [],
        subject: '',
        textBody: '',
        snippet: '',
      })
      await added.save()
      for (const file of upload.files) {
        const waiting = MailSeal.accept(new Attachment()).useTransaction(trx)
        waiting.fill({
          messageId: added.id,
          filename: '',
          contentType: '',
          size: file.size,
          sealKey: file.seal.key,
          sealSalt: file.seal.salt,
          sealedMeta: file.meta,
          // Until it comes (storeFile).
          content: Buffer.alloc(0),
        })
        await waiting.save()
      }
      return { message: added, muted: skipsInbox }
    })

    if (muted) ImapWriter.queueSync(message, { moved: true })
    else if (row.folder === 'inbox' && !upload.history) {
      await RulesService.applyMatched(message, upload.rules)
      if (upload.waiting.length && message.folder === 'inbox') {
        await message.merge({ rulesWaiting: upload.waiting }).save()
      }
    }
    return { id: message.id, files: await this.missing(message.id) }
  }

  private static async existing(
    account: MailAccount,
    row: Place,
    upload: StoredUpload
  ): Promise<Stored | null> {
    if (upload.uid === null) {
      const [same] = await this.withMessageIds(account, [upload.messageId!])
      return same ? { id: same.id, files: await this.missing(same.id) } : null
    }
    const { uid } = upload
    const here = await Message.query()
      .where('mailAccountId', account.id)
      .where('imapPath', row.path)
      .where('imapUid', upload.uid)
      .first()
    if (here) return { id: here.id, files: await this.missing(here.id) }
    if (!upload.messageId) return null
    // The website brought it in, wherever it has been moved here since.
    const found = await Message.query()
      .where('mailAccountId', account.id)
      .where('imapPath', row.path)
      .whereNull('imapUid')
      .where('messageId', upload.messageId)
      .first()
    if (found) {
      await this.locate(found, row.path, uid)
      return { id: found.id, files: await this.missing(found.id) }
    }
    if (row.folder === 'sent') {
      const at = {
        date: upload.date ? DateTime.fromISO(upload.date) : DateTime.now(),
        path: row.path,
        uid,
      }
      if (await SealedOutbox.turnedUp(account.userId, upload.messageId, at)) {
        return { id: null, files: [] }
      }
    }
    const query = Message.query()
      .where('userId', account.userId)
      .where('folder', row.folder)
      .where('messageId', upload.messageId)
    if (row.folder === 'custom') query.where('customFolderId', row.customFolderId ?? 0)
    const same = await query.first()
    if (!same) return null
    // Sent or moved here from Chatter: now it's known where it is on its server too.
    if (!same.imapUid) {
      same.mailAccountId = account.id
      await this.locate(same, row.path, uid)
    }
    return { id: null, files: [] }
  }

  /** Now it's known where a message is on the mail server: also for what's still to be done to it. */
  private static async locate(message: Message, path: string, uid: number) {
    await message.merge({ imapPath: path, imapUid: uid }).save()
    await db
      .from('mail_changes')
      .where('message_id', message.id)
      .whereNull('imap_uid')
      .update({ imap_path: path, imap_uid: uid })
  }

  /* -------------------------------- The website ------------------------------- */

  /** Received mail of an account, by its Message-IDs' hashes. */
  private static withMessageIds(account: MailAccount, messageIds: string[]) {
    return Message.query()
      .where('mailAccountId', account.id)
      .where('source', 'imap')
      .whereNot('folder', 'sent')
      .whereIn('messageId', messageIds)
  }

  /** Which of the messages in the provider's Inbox are here, with all their files. */
  static async inInbox(account: MailAccount, messageIds: string[]): Promise<InboxMessage[]> {
    const messages = await this.withMessageIds(account, messageIds)
    const ids = messages.map(({ id }) => id)
    const partly = await db
      .from('mail_attachments')
      .whereIn('message_id', ids)
      .whereRaw('length(content) = 0')
      .distinct('message_id')
    const waiting = await db.from('mail_changes').whereIn('message_id', ids).select('message_id')
    const missing = new Set(partly.map((file) => Number(file.message_id)))
    const changing = new Set(waiting.map((change) => Number(change.message_id)))
    return messages
      .filter(({ id }) => !missing.has(id))
      .map((message) => ({
        id: message.id,
        messageId: message.messageId!,
        isRead: message.isRead,
        isStarred: message.isStarred,
        flagColor: message.flagColor ?? null,
        settled: message.folder === 'inbox' && !changing.has(message.id),
      }))
  }

  /** Read or flagged in another mail app. */
  static async marked(account: MailAccount, changed: (Marks & { id: number })[]) {
    for (const { id, isRead, isStarred, flagColor } of changed) {
      const message = await Message.query()
        .where('mailAccountId', account.id)
        .where('folder', 'inbox')
        .where('id', id)
        .first()
      await message?.merge({ isRead, isStarred, flagColor }).save()
    }
  }

  /** Mail the website found in the provider's Inbox. */
  static async storeFound(account: MailAccount, upload: InboxUpload) {
    if (!upload.messageId) throw new CourierError('It has no Message-ID.', 422, 'E_NO_ID')
    // What IMAP calls every Inbox. A device that fetches the mailbox finds it there.
    return this.store(account, INBOX, { ...upload, uid: null })
  }

  /** What was changed here, but not deleted for good: without its Message-ID, it can't be found. */
  private static async websiteChanges(account: MailAccount): Promise<WebsiteChange[]> {
    const rows = await db
      .from('mail_changes')
      .where('mail_account_id', account.id)
      .whereNotNull('message_id')
      .orderBy('id')
      .limit(CHANGES_AT_ONCE)
    const found = await Message.query().whereIn(
      'id',
      rows.map((row) => row.message_id)
    )
    const messages = new Map(found.map((message) => [message.id, message]))
    const changes: WebsiteChange[] = []
    for (const row of rows) {
      const message = messages.get(Number(row.message_id))
      // The server doesn't open one to look: the page does.
      if (!message?.sealKey) continue
      const { id, folder, isRead, isStarred } = message
      const place = row.moved ? await this.destination(account, message) : null
      const custom = message.customFolderId ? await CustomFolder.find(message.customFolderId) : null
      changes.push({
        id: Number(row.id),
        version: Number(row.version),
        message: id,
        isRead,
        isStarred,
        movedTo: row.moved
          ? { folder, name: custom?.name ?? null, path: place?.path ?? null }
          : null,
      })
    }
    return changes
  }

  /** Files of a message that are still to come, by their place in it. */
  private static async missing(messageId: number) {
    const files = await db
      .from('mail_attachments')
      .where('message_id', messageId)
      .orderBy('id')
      .select('id', db.raw('length(content) as length'))
    return files.flatMap((file, index) => (Number(file.length) ? [] : [{ index, id: file.id }]))
  }

  /** The content of one of those files, sealed. */
  static async storeFile(account: MailAccount, id: number, content: Buffer) {
    const file = await Attachment.query()
      .where('id', id)
      .whereHas('message', (message) => message.where('mailAccountId', account.id))
      .first()
    if (!file) throw new CourierError('That file is gone.', 404, 'E_FILE_GONE')
    // Once it's here, it stays as it is.
    if (file.content.length) return
    await db.from('mail_attachments').where('id', id).update({ content })
  }

  /* --------------------------------- Changes -------------------------------- */

  /** What was changed here and isn't on the mail server yet, oldest first. */
  static async changes(account: MailAccount): Promise<CourierChange[]> {
    const rows = await db
      .from('mail_changes')
      .where('mail_account_id', account.id)
      // The others are still to be found there (see locate).
      .whereNotNull('imap_uid')
      .orderBy('id')
      .limit(CHANGES_AT_ONCE)
    const ids = rows.map((row) => row.message_id).filter(Boolean)
    const found = await Message.query().whereIn('id', ids)
    const messages = new Map(found.map((message) => [message.id, message]))
    const changes: CourierChange[] = []
    for (const row of rows) {
      const at = { path: row.imap_path as string, uid: Number(row.imap_uid) }
      // The version says which state of it the device was given (see done).
      const id = Number(row.id)
      if (!row.message_id) {
        changes.push({ id, version: Number(row.version), kind: 'delete', ...at })
        continue
      }
      const message = messages.get(Number(row.message_id))
      if (!message) continue
      const { isRead, isStarred, flagColor } = message
      changes.push({
        id,
        version: Number(row.version),
        kind: 'update',
        ...at,
        isRead,
        isStarred,
        flagColor: flagColor ?? null,
        moveTo: row.moved ? await this.destination(account, message) : null,
      })
    }
    return changes
  }

  /** What a mailbox's row becomes when its owner's devices take it over: nothing here opens it. */
  static readonly PRIVATE = {
    fetchedBy: 'devices' as const,
    privateAgainAt: null,
    imapHost: null,
    imapPort: null,
    imapSecure: true,
    imapUsername: null,
    imapPassword: null,
    smtpHost: null,
    smtpPort: null,
    smtpSecure: true,
    smtpUsername: null,
    smtpPassword: null,
    oauthRefreshToken: null,
    oauthAccessToken: null,
    oauthExpiresAt: null,
    lastSyncError: null,
  }

  /**
   * Mailboxes that were Always on for a while, for a vacation reply, and whose
   * time is over: their sign-in goes, and devices fetch them again. One that
   * this server is just syncing, or still has mail to send from, waits for
   * the next look (every second, by the scheduler).
   */
  static async privateAgain(now = DateTime.now()) {
    const due = await MailAccount.query()
      .where('fetchedBy', 'server')
      .whereNotNull('privateAgainAt')
      .where('privateAgainAt', '<=', sqlTime(now))
    for (const account of due) {
      if (MailSyncService.syncing(account.id) || (await SealedOutbox.holds(account.id))) continue
      await account.merge(this.PRIVATE).save()
    }
  }

  /** The vacation reply they're Always on for ends then, or just now. */
  static async vacationEnds(userId: number, at: DateTime) {
    await MailAccount.query()
      .where('userId', userId)
      .where('fetchedBy', 'server')
      .whereNotNull('privateAgainAt')
      .update({ privateAgainAt: sqlTime(at) })
  }

  /** This server fetches the mailbox from now on: it makes the changes no device has made yet. */
  static async handBack(accountId: number) {
    const rows = await db.from('mail_changes').where('mail_account_id', accountId).orderBy('id')
    for (const row of rows) {
      const message = row.message_id ? await Message.find(row.message_id) : null
      if (message) ImapWriter.queueSync(message, { moved: Boolean(row.moved) })
      else if (!row.message_id) {
        ImapWriter.queueDelete({
          mailAccountId: accountId,
          imapPath: row.imap_path,
          imapUid: Number(row.imap_uid),
        })
      }
    }
    await db.from('mail_changes').where('mail_account_id', accountId).delete()
    await db
      .from('mail_accounts')
      .where('id', accountId)
      .update({ courier_id: null, courier_until: null })
  }

  /** Where a message that was moved here goes on the mail server. Null: nowhere there. */
  private static async destination(account: MailAccount, message: Message) {
    if (message.folder !== 'custom') {
      const path = await ImapWriter.pathFor(account.id, message.folder)
      return path && path !== message.imapPath ? { path, create: false } : null
    }
    if (!message.customFolderId) return null
    const row = await MailAccountFolder.query()
      .where('mailAccountId', account.id)
      .where('customFolderId', message.customFolderId)
      .where('ignored', false)
      .first()
    if (row) return row.path === message.imapPath ? null : { path: row.path, create: false }
    const folder = await CustomFolder.find(message.customFolderId)
    return folder ? { path: folder.name, create: true } : null
  }

  /**
   * A device made a change. `to`: where the message is now, if it moved it
   * (without a UID when the server didn't say: the next sync finds it).
   */
  static async done(
    account: MailAccount,
    id: number,
    version: number,
    to: { path: string | null; uid: number | null } | null
  ) {
    const row = await db
      .from('mail_changes')
      .where('id', id)
      .where('mail_account_id', account.id)
      .first()
    if (!row) return
    const message = row.message_id ? await Message.find(row.message_id) : null
    if (message && to) {
      if (to.path && message.folder === 'custom' && message.customFolderId) {
        await MailAccountFolder.updateOrCreate(
          { mailAccountId: account.id, path: to.path },
          { folder: 'custom', customFolderId: message.customFolderId, ignored: false }
        )
      }
      await message.merge({ imapPath: to.path, imapUid: to.uid }).save()
    }
    // Changed again meanwhile: that's still to be done, from where it is now.
    if (Number(row.version) !== version) {
      if (to) {
        await db
          .from('mail_changes')
          .where('id', id)
          .update({ imap_path: to.path, imap_uid: to.uid })
      }
      return
    }
    await db.from('mail_changes').where('id', id).delete()
  }
}
