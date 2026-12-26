import { createHmac, hkdfSync } from 'node:crypto'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import encryption from '@adonisjs/core/services/encryption'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import LocalMailMode from '#services/local_mail_mode'
import type Message from '#models/mail/message'
import type Attachment from '#models/mail/attachment'
import { type Bytes, fromB64, toB64 } from '#shared/e2ee/bytes'
import {
  type BatchKey,
  type ItemKeys,
  type MailPublicKey,
  type Seal,
  type SealedBody,
  type SealedHead,
  type SealedMeta,
  type SealedText,
  batchKeyOwner,
  itemKey,
  newBatchKey,
  newSalt,
  openBytes,
  openJson,
  sealBytes,
  sealJson,
} from '#shared/e2ee/mail'

/** Mail that's sealed, and no key came with the request (or it's not this message's any more). */
export class MailSealedError extends Error {
  status = 409
  code = 'E_MAIL_SEALED'

  constructor(message = 'This message is encrypted. Update Chatter on this device to use it.') {
    super(message)
  }
}

/** How long one batch key seals new mail, and how many items at most. */
const BATCH_MS = 10 * 60_000
const BATCH_ITEMS = 1000

/** What a message says. In a sealed message's row, these are all empty. */
const CONTENT = [
  'messageId',
  'inReplyTo',
  'references',
  'fromName',
  'fromAddress',
  'to',
  'cc',
  'bcc',
  'replyTo',
  'subject',
  'textBody',
  'htmlBody',
  'snippet',
  'listUnsubscribe',
  'listUnsubscribePost',
] as const
type Content = Pick<Message, (typeof CONTENT)[number]>

const FILE_CONTENT = ['filename', 'contentType', 'contentId', 'content'] as const
type FileContent = Pick<Attachment, (typeof FILE_CONTENT)[number]>

type Client = TransactionClientContract | undefined
type OwnKey = { id: string; public: MailPublicKey }

/** Hashes stand out from Message-IDs, which are never written like this. */
const HASH_PREFIX = 'h:'

/**
 * Seals mail as it's stored, for people whose devices gave this server a
 * public key (MailKeysController), so that nothing kept here can be read
 * here. The models call it whenever they're saved (Message, Attachment): no
 * code that stores mail can forget to.
 *
 * A message is readable here only
 * - as it arrives or is written, until whoever handles it is done;
 * - when a device sends that one message's key along, because it asked for
 *   something only the server can do with it (`release`): sending a draft, an
 *   .eml file, answering an invite, unsubscribing.
 *
 * Messages in memory carry their text as ever; what was opened is kept in
 * weak maps beside them, never in a column.
 */
export default class MailSeal {
  /* ---------------------------------- Keys --------------------------------- */

  /** Someone's public key, or null: their mail is kept as it is. */
  static async keyOf(userId: number, client?: Client): Promise<OwnKey | null> {
    // On the person's own computer, only their computer has it anyway.
    if (LocalMailMode.enabled) return null
    const row = await (client ?? db).from('mail_keys').where('user_id', userId).first()
    return row ? { id: row.key_id, public: JSON.parse(row.public_key) } : null
  }

  /** Whether what a device sealed can be opened by its owner's devices: with the keys they use now. */
  static async sealedToOwn(userId: number, seals: Seal[]) {
    const key = await this.keyOf(userId)
    return Boolean(key) && seals.every((seal) => batchKeyOwner(seal.key) === key!.id)
  }

  private static batches = new Map<string, BatchKey & { until: number; left: number }>()

  /** The key new items are sealed with now. Only ever in this process's memory. */
  private static batch(key: OwnKey) {
    const now = Date.now()
    for (const [id, batch] of this.batches) {
      if (batch.until <= now || batch.left <= 0) {
        batch.key.fill(0)
        this.batches.delete(id)
      }
    }
    let batch = this.batches.get(key.id)
    if (!batch) {
      batch = { ...newBatchKey(key.public), until: now + BATCH_MS, left: BATCH_ITEMS }
      this.batches.set(key.id, batch)
    }
    batch.left--
    return batch
  }

  /** A new message's or file's key, and what's stored beside it. */
  static newItem(key: OwnKey) {
    const batch = this.batch(key)
    const salt = newSalt()
    return { sealKey: batch.sealed, sealSalt: salt, item: itemKey(batch.key, salt) }
  }

  /**
   * A stand-in for a Message-ID, a conversation or an address, that's the same
   * every time but can't be turned back. Whoever has APP_KEY can still check a
   * guess against it.
   */
  static hash(userId: number, value: string): string
  static hash(userId: number, value: string | null): string | null
  static hash(userId: number, value: string | null) {
    if (value === null || value.startsWith(HASH_PREFIX)) return value
    return (
      HASH_PREFIX + createHmac('sha256', hashKey()).update(`${userId}:${value}`).digest('base64url')
    )
  }

  /* -------------------------------- Messages ------------------------------- */

  private static opened = new WeakMap<Message, Bytes>()
  private static shown = new WeakMap<Message, Content>()
  private static fileKeys = new WeakMap<Message, Record<string, string>>()

  static isOpen(message: Message) {
    return !message.sealKey || this.opened.has(message)
  }

  /** What a message's row holds once sealed with `item`. */
  static async sealedRow(userId: number, content: Content, item: Uint8Array) {
    const from = content.fromAddress
      ? { name: content.fromName ?? '', address: content.fromAddress }
      : null
    const head: SealedHead = {
      from,
      to: content.to ?? [],
      cc: content.cc ?? [],
      bcc: content.bcc ?? [],
      subject: content.subject ?? '',
      snippet: content.snippet ?? '',
    }
    const text: SealedText = { text: content.textBody ?? '' }
    const body: SealedBody = {
      html: content.htmlBody ?? null,
      replyTo: content.replyTo ?? [],
      messageId: content.messageId ?? null,
      inReplyTo: content.inReplyTo ?? null,
      references: content.references ?? null,
      listUnsubscribe: content.listUnsubscribe ?? null,
      listUnsubscribePost: Boolean(content.listUnsubscribePost),
    }
    const [sealedHead, sealedText, sealedBody] = await Promise.all([
      sealJson(item, 'head', head),
      sealJson(item, 'text', text),
      sealJson(item, 'body', body),
    ])
    return {
      sealedHead,
      sealedText,
      sealedBody,
      messageId: this.hash(userId, content.messageId ?? null),
      inReplyTo: null,
      references: null,
      fromName: null,
      fromAddress: null,
      to: [],
      cc: [],
      bcc: [],
      replyTo: [],
      subject: '',
      textBody: '',
      htmlBody: null,
      snippet: '',
      listUnsubscribe: null,
      listUnsubscribePost: false,
    }
  }

  private static sealedByDevice = new WeakSet<Message | Attachment>()

  /** A new message, or a file on one, that a device sealed itself: saved as it is. */
  static accept<T extends Message | Attachment>(item: T) {
    this.sealedByDevice.add(item)
    return item
  }

  /** Before a message is saved: what it says is sealed, and only that is written. */
  static async beforeSave(message: Message) {
    if (this.sealedByDevice.delete(message)) return
    const changed = CONTENT.some((field) => field in message.$dirty)
    if (message.sealKey && !changed) return
    if (message.sealKey && !this.opened.has(message)) throw new MailSealedError()
    const key = await this.keyOf(message.userId, message.$trx)
    if (!key) {
      if (message.sealKey) throw new MailSealedError()
      return
    }

    // Kept as it was until now: its files are sealed along with it.
    if (message.$isPersisted && !message.sealKey) await this.sealFilesOf(message, key)

    const content = Object.fromEntries(
      CONTENT.map((field) => [field, message[field]])
    ) as unknown as Content
    let item = this.opened.get(message)
    if (!message.sealKey || !item) {
      const fresh = this.newItem(key)
      item = fresh.item
      message.sealKey = fresh.sealKey
      message.sealSalt = fresh.sealSalt
    }
    message.threadKey = this.hash(message.userId, message.threadKey ?? null)
    message.merge(await this.sealedRow(message.userId, content, item))
    this.opened.set(message, item)
    this.shown.set(message, content)
  }

  /** After it: the message in memory reads as it did. */
  static afterSave(message: Message) {
    const content = this.shown.get(message)
    if (!content) return
    this.shown.delete(message)
    this.show(message, content)
  }

  /** Puts text on a message without counting it as a change to save. */
  private static show(message: Message, content: Content) {
    const waiting = { ...message.$dirty }
    message.merge(content)
    message.$hydrateOriginals()
    // Anything else that was waiting to be saved still is.
    for (const [field, value] of Object.entries(waiting)) {
      if (!(CONTENT as readonly string[]).includes(field)) delete message.$original[field]
      message.$attributes[field] = value
    }
  }

  /** Whether a mailbox's mail is never opened here, not even with keys (its devices fetch it). */
  private static async keptFromServer(accountId: number) {
    const account = await db
      .from('mail_accounts')
      .where('id', accountId)
      .select('fetched_by')
      .first()
    return account?.fetched_by === 'devices'
  }

  /**
   * Opens a message with the keys a device sent. Its files are opened with
   * the same keys once they're loaded (`openFiles`). Nothing to do for a
   * message that isn't sealed.
   */
  static async release(message: Message, keys: ItemKeys | null | undefined) {
    if (!message.sealKey) return message
    if (message.mailAccountId && (await this.keptFromServer(message.mailAccountId))) {
      throw new MailSealedError('This mailbox’s mail is only opened on your devices.')
    }
    if (!keys) throw new MailSealedError()
    const item = readKey(keys.message)
    let head: SealedHead
    let text: SealedText
    let body: SealedBody
    try {
      ;[head, text, body] = await Promise.all([
        openJson<SealedHead>(item, 'head', message.sealedHead!),
        openJson<SealedText>(item, 'text', message.sealedText!),
        openJson<SealedBody>(item, 'body', message.sealedBody!),
      ])
    } catch {
      throw new MailSealedError('This message changed since it was opened. Open it again.')
    }
    this.opened.set(message, item)
    this.fileKeys.set(message, keys.files ?? {})
    this.show(message, {
      fromName: head.from?.name || null,
      fromAddress: head.from?.address ?? null,
      to: head.to,
      cc: head.cc,
      bcc: head.bcc,
      subject: head.subject,
      snippet: head.snippet,
      textBody: text.text,
      htmlBody: body.html,
      replyTo: body.replyTo,
      messageId: body.messageId,
      inReplyTo: body.inReplyTo,
      references: body.references,
      listUnsubscribe: body.listUnsubscribe,
      listUnsubscribePost: body.listUnsubscribePost,
    })
    return message
  }

  /**
   * The same message loaded again (a background job does, to see what became
   * of it), read as the one in memory. False if it has changed since.
   */
  static async carry(from: Message, to: Message) {
    if (!to.sealKey) return true
    const item = this.opened.get(from)
    if (!item || from.sealSalt !== to.sealSalt) return false
    await this.release(to, { message: toB64(item) })
    return true
  }

  /** The keys to an open message and its open files. */
  static keysOf(message: Message): ItemKeys | null {
    const item = this.opened.get(message)
    if (!item) return null
    const files: Record<string, string> = {}
    for (const file of message.attachments ?? []) {
      const key = this.openedFiles.get(file)
      if (key) files[file.id] = toB64(key)
    }
    return { message: toB64(item), files }
  }

  /* ---------------------------------- Files --------------------------------- */

  private static openedFiles = new WeakMap<Attachment, Bytes>()
  private static shownFiles = new WeakMap<Attachment, FileContent>()

  static async sealedFile(content: FileContent, item: Uint8Array) {
    const meta: SealedMeta = {
      filename: content.filename,
      contentType: content.contentType,
      contentId: content.contentId ?? null,
    }
    return {
      sealedMeta: await sealJson(item, 'meta', meta),
      filename: '',
      contentType: '',
      contentId: null,
      content: Buffer.from(await sealBytes(item, 'file', content.content)),
    }
  }

  /** Seals the stored files of a message that wasn't sealed until now. */
  private static async sealFilesOf(message: Message, key: OwnKey) {
    const client = message.$trx ?? db
    const rows = await client
      .from('mail_attachments')
      .where('message_id', message.id)
      .whereNull('seal_key')
    for (const row of rows) {
      const fresh = this.newItem(key)
      const sealed = await this.sealedFile(
        {
          filename: row.filename,
          contentType: row.content_type,
          contentId: row.content_id,
          content: row.content,
        },
        fresh.item
      )
      await client.from('mail_attachments').where('id', row.id).update({
        filename: sealed.filename,
        content_type: sealed.contentType,
        content_id: sealed.contentId,
        content: sealed.content,
        sealed_meta: sealed.sealedMeta,
        seal_key: fresh.sealKey,
        seal_salt: fresh.sealSalt,
      })
    }
  }

  static async beforeSaveFile(file: Attachment) {
    if (this.sealedByDevice.delete(file)) return
    const changed = FILE_CONTENT.some((field) => field in file.$dirty)
    if (file.sealKey && !changed) return
    if (file.sealKey && !this.openedFiles.has(file)) throw new MailSealedError()
    const client = file.$trx ?? db
    const owner = await client
      .from('mail_messages')
      .where('id', file.messageId)
      .select('user_id')
      .first()
    const key = owner && (await this.keyOf(Number(owner.user_id), file.$trx))
    if (!key) {
      if (file.sealKey) throw new MailSealedError()
      return
    }
    const content = {
      filename: file.filename,
      contentType: file.contentType,
      contentId: file.contentId ?? null,
      content: file.content,
    }
    const fresh = this.newItem(key)
    file.merge({
      sealKey: fresh.sealKey,
      sealSalt: fresh.sealSalt,
      ...(await this.sealedFile(content, fresh.item)),
    })
    this.openedFiles.set(file, fresh.item)
    this.shownFiles.set(file, content)
  }

  static afterSaveFile(file: Attachment) {
    const content = this.shownFiles.get(file)
    if (!content) return
    this.shownFiles.delete(file)
    file.merge(content)
    file.$original = { ...file.$attributes }
  }

  /**
   * Opens an open message's files, loaded with it, with the keys that came
   * for them: all of them, or only the ones there's a key for (`some`).
   */
  static async openFiles(message: Message, { some = false } = {}) {
    const keys = this.fileKeys.get(message) ?? {}
    for (const file of message.attachments ?? []) {
      if (!file.sealKey || this.openedFiles.has(file)) continue
      const given = keys[String(file.id)]
      if (!given && some) continue
      if (!given) throw new MailSealedError()
      await this.openFile(file, readKey(given))
    }
    return message
  }

  private static async openFile(file: Attachment, item: Bytes) {
    let meta: SealedMeta
    let content: Bytes
    try {
      ;[meta, content] = await Promise.all([
        openJson<SealedMeta>(item, 'meta', file.sealedMeta!),
        openBytes(item, 'file', new Uint8Array(file.content)),
      ])
    } catch {
      throw new MailSealedError('A file on this message changed. Open the message again.')
    }
    this.openedFiles.set(file, item)
    file.merge({ ...meta, content: Buffer.from(content.buffer) })
    file.$original = { ...file.$attributes }
  }

  /* ------------------------------ While it waits ----------------------------- */

  /**
   * An open message, its files loaded and open, that goes out later has to be
   * read then, with nobody there to open it: its keys are kept with it until it's sent, encrypted with
   * APP_KEY. This server can read it meanwhile, and the app says so.
   */
  static hold(message: Message) {
    const keys = this.keysOf(message)
    message.releasedKeys = keys ? encryption.encrypt(keys, undefined, 'mail-release') : null
  }

  /** Opens a waiting message with the keys kept with it. */
  static async openHeld(message: Message) {
    if (!message.sealKey) return message
    const keys = message.releasedKeys
      ? encryption.decrypt<ItemKeys>(message.releasedKeys, 'mail-release')
      : null
    return this.release(message, keys)
  }

  /**
   * Seals an open message and its files (loaded and open) all over again,
   * under new keys, so the ones that were kept open nothing. The message is
   * for the caller to save. One that isn't open just loses the keys kept
   * with it.
   */
  static async reseal(message: Message) {
    message.releasedKeys = null
    if (!this.isOpen(message) || !(await this.keyOf(message.userId))) return
    for (const file of message.attachments ?? []) {
      if (file.sealKey && !this.openedFiles.has(file)) continue
      this.openedFiles.delete(file)
      file.sealKey = null
      await file.save()
    }
    this.opened.delete(message)
    this.fileKeys.delete(message)
    message.sealKey = null
  }

  /** For tests: the next item is sealed with a new batch key. */
  static forgetBatches() {
    for (const batch of this.batches.values()) batch.key.fill(0)
    this.batches.clear()
  }
}

let hashSecret: Buffer | null = null

function hashKey() {
  hashSecret ??= Buffer.from(
    hkdfSync('sha256', env.get('APP_KEY').release(), '', 'chatter/mail-hash', 32)
  )
  return hashSecret
}

function readKey(value: string): Bytes {
  try {
    const key = fromB64(value)
    if (key.length === 32) return key
  } catch {
    // Not a key.
  }
  throw new MailSealedError('That key doesn’t open this message.')
}
