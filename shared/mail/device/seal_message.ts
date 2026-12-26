/** Seals a message on the device that fetched it, the way the server does (MailSeal). */
import {
  type MailPublicKey,
  type SealedBody,
  type SealedHead,
  type SealedMeta,
  type SealedText,
  type BatchKey,
  deviceHash,
  itemKey,
  newBatchKey,
  newSalt,
  sealBytes,
  sealJson,
} from '../../e2ee/mail.js'
import { MAX_FILE, MAX_HTML, MAX_TEXT, type SealedUpload } from '../courier.js'
import { formatAddressList } from '../addresses.js'
import { htmlToText, snippetOf } from '../message_html.js'
import type { RuleSubject } from '../rules.js'
import { threadKeyFor } from '../threads.js'
import type { ReadMessage } from './read_message.js'

/** All a device needs to seal mail: nothing here can open any. */
export type SealingKeys = { publicKey: MailPublicKey; hashKey: Uint8Array }

/** Items sealed under one batch key, at most. */
const BATCH_ITEMS = 1000

type Contents = Pick<
  SealedUpload,
  'seal' | 'head' | 'text' | 'body' | 'messageId' | 'threadKey' | 'date' | 'files'
>

export class Sealer {
  private keys: SealingKeys
  private batch: BatchKey | null = null
  private left = 0

  constructor(keys: SealingKeys) {
    this.keys = keys
  }

  private newItem() {
    if (!this.batch || this.left <= 0) {
      this.close()
      this.batch = newBatchKey(this.keys.publicKey)
      this.left = BATCH_ITEMS
    }
    this.left--
    const salt = newSalt()
    return { seal: { key: this.batch.sealed, salt }, item: itemKey(this.batch.key, salt) }
  }

  /** Forgets the key it was using. */
  close() {
    this.batch?.key.fill(0)
    this.batch = null
  }

  /** A message's own parts. */
  async parts(head: SealedHead, text: SealedText, body: SealedBody) {
    const { seal, item } = this.newItem()
    return {
      seal,
      head: await sealJson(item, 'head', head),
      text: await sealJson(item, 'text', text),
      body: await sealJson(item, 'body', body),
    }
  }

  async file(meta: SealedMeta, content: Uint8Array) {
    const { seal, item } = this.newItem()
    return {
      seal,
      meta: await sealJson(item, 'meta', meta),
      content: await sealBytes(item, 'file', content),
    }
  }

  /** What the server tells messages and conversations apart by. */
  ids(message: { messageId: string | null; inReplyTo: string | null; references: string | null }) {
    const { messageId, inReplyTo, references } = message
    const hash = (value: string | null) => value && deviceHash(this.keys.hashKey, value)
    return {
      messageId: hash(messageId),
      threadKey: hash(threadKeyFor(messageId, inReplyTo, references)),
    }
  }

  /** What to upload for a message, and its files, sealed, in the same order. */
  async seal(message: ReadMessage, note: string): Promise<{ upload: Contents; files: Bytes[] }> {
    const text = textOf(message)
    const { from, to, cc, bcc, replyTo, messageId, inReplyTo, references } = message
    const { html, listUnsubscribe, listUnsubscribePost } = message
    const parts = await this.parts(
      { from, to, cc, bcc, subject: message.subject.slice(0, 998), snippet: snippetOf(text) },
      { text: text.slice(0, MAX_TEXT) + note },
      {
        html: html && html.length <= MAX_HTML ? html : null,
        replyTo,
        messageId,
        inReplyTo,
        references,
        listUnsubscribe: listUnsubscribe?.slice(0, 5000) ?? null,
        listUnsubscribePost,
      }
    )
    const files: Bytes[] = []
    const described: Contents['files'] = []
    for (const file of message.files) {
      if (file.size > MAX_FILE) continue
      const { filename, contentType, contentId, size, content } = file
      const sealed = await this.file(
        { filename: (filename ?? 'attachment').slice(0, 255), contentType, contentId },
        content
      )
      described.push({ seal: sealed.seal, meta: sealed.meta, size })
      files.push(sealed.content)
    }
    return {
      upload: { ...parts, ...this.ids(message), date: message.date, files: described },
      files,
    }
  }
}

type Bytes = Uint8Array

const textOf = (message: ReadMessage) =>
  message.text ?? (message.html ? htmlToText(message.html.slice(0, MAX_HTML)) : '')

/** What the person's rules look at. */
export const ruleSubject = (message: ReadMessage, accountId: number): RuleSubject => ({
  from: formatAddressList(message.from ? [message.from] : []),
  to: formatAddressList(message.to),
  cc: formatAddressList(message.cc),
  subject: message.subject,
  body: textOf(message),
  hasAttachments: message.files.length > 0,
  accountId,
})
