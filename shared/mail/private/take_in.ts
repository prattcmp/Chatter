/**
 * A message a device got, taken apart into what the vault keeps of it: what
 * lists show (its item), and the rest (its blobs).
 */
import { formatAddressList } from '../addresses.js'
import { ruleMatches, type RuleSubject } from '../rules.js'
import { htmlToText, snippetOf } from '../message_html.js'
import { threadKeyFor } from '../threads.js'
import type { ReadMessage } from '../device/read_message.js'
import { utf8 } from '../../e2ee/bytes.js'
import { PART_BYTES } from '../vault/vault.js'
import type { BodyRecord, FileRecord, MessageRecord, RuleRecord } from './records.js'

/** Largest parts of a message that are kept; what's over is left on the mail server. */
export const MAX_TEXT = 512 * 1024
export const MAX_HTML = 2 * 1024 * 1024
/** Of a message's text and HTML together, as it's kept: some scripts take three bytes for a letter. */
const MAX_BODY = 5 * 1024 * 1024
export const MAX_FILE = 25 * 1024 * 1024
/** A message larger than this is brought in without its files. */
export const MAX_SOURCE = 40 * 1024 * 1024
/** Who a message is between is in its item, which has a largest size: a mailing to thousands is cut. */
const MOST_PEOPLE = 300

export type Blob = { name: string; bytes: Uint8Array; keep?: boolean }

const textOf = (message: ReadMessage) =>
  message.text ?? (message.html ? htmlToText(message.html.slice(0, MAX_HTML)) : '')

/** A file's blobs, each a part of it. */
export function fileBlobs(
  name: string,
  file: { filename: string; contentType: string; contentId: string | null; content: Uint8Array }
): { record: FileRecord; blobs: Blob[] } {
  const { filename, contentType, contentId, content } = file
  const parts = Math.max(1, Math.ceil(content.length / PART_BYTES))
  return {
    record: { blob: name, parts, filename, contentType, contentId, size: content.length },
    blobs: Array.from({ length: parts }, (_, part) => ({
      name: `${name}/${part}`,
      bytes: content.subarray(part * PART_BYTES, (part + 1) * PART_BYTES),
    })),
  }
}

export const bodyFits = (body: BodyRecord) => utf8(JSON.stringify(body)).length <= MAX_BODY

export const bodyBlob = (name: string, body: BodyRecord): Blob => ({
  name,
  bytes: utf8(JSON.stringify(body)),
  keep: true,
})

/** All of a message's blobs, to delete them. */
export const blobsOf = ({ body, files }: Pick<MessageRecord, 'body' | 'files'>) => [
  ...(typeof body === 'string' ? [body] : []),
  ...files.flatMap(({ blob, parts }) =>
    Array.from({ length: parts }, (_, part) => `${blob}/${part}`)
  ),
]

type Contents = Pick<
  MessageRecord,
  | 'messageId'
  | 'thread'
  | 'from'
  | 'to'
  | 'cc'
  | 'bcc'
  | 'subject'
  | 'snippet'
  | 'date'
  | 'body'
  | 'files'
>

/** `name`: what its blobs' names start with. */
export function takeApart(
  message: ReadMessage,
  name: string,
  note: string,
  now = new Date()
): { contents: Contents; blobs: Blob[] } {
  const text = textOf(message)
  const { from, to, cc, bcc, replyTo, messageId, inReplyTo, references, html } = message
  const body: BodyRecord = {
    text: text.slice(0, MAX_TEXT) + note,
    html: html && html.length <= MAX_HTML ? html : null,
    replyTo,
    inReplyTo,
    references,
    listUnsubscribe: message.listUnsubscribe?.slice(0, 5000) ?? null,
    listUnsubscribePost: message.listUnsubscribePost,
  }
  if (!bodyFits(body)) body.html = null
  const files = message.files
    .filter((file) => file.size <= MAX_FILE)
    .map(({ filename, contentType, contentId, content }, index) =>
      fileBlobs(`${name}/${index}`, {
        filename: (filename ?? 'attachment').slice(0, 255),
        contentType,
        contentId,
        content,
      })
    )
  const bodyName = `${name}/body`
  return {
    contents: {
      messageId,
      thread: threadKeyFor(messageId, inReplyTo, references),
      from,
      to: to.slice(0, MOST_PEOPLE),
      cc: cc.slice(0, MOST_PEOPLE),
      bcc: bcc.slice(0, MOST_PEOPLE),
      subject: message.subject.slice(0, 998),
      snippet: snippetOf(text),
      date: message.date ?? now.toISOString(),
      body: bodyName,
      files: files.map(({ record }) => record),
    },
    blobs: [bodyBlob(bodyName, body), ...files.flatMap(({ blobs }) => blobs)],
  }
}

/** What was left on the mail server, said at the end of the text. */
export function noteOn(files: { filename: string | null; size: number }[], large: boolean) {
  if (large) {
    return '\n\n[This message is over 40 MB. Chatter brought in only its beginning, without its files.]'
  }
  const left = files.filter((file) => file.size > MAX_FILE)
  if (!left.length) return ''
  const names = left.map((file) => file.filename ?? 'unnamed').join(', ')
  return `\n\n[Chatter left out ${left.length === 1 ? 'a file' : `${left.length} files`} over 25 MB: ${names}]`
}

/** What rules look at in a message that just came. */
export const subjectOf = (message: ReadMessage, account: number): RuleSubject => ({
  from: formatAddressList(message.from ? [message.from] : []),
  to: formatAddressList(message.to),
  cc: formatAddressList(message.cc),
  subject: message.subject,
  body: textOf(message),
  hasAttachments: message.files.length > 0,
  accountId: account,
})

type Rule = Pick<RuleRecord, 'id' | 'match' | 'conditions' | 'stopProcessing'>

/**
 * The person's rules that a message matches, in order, and those that wait:
 * their question for the local AI is asked later, by the desktop app.
 */
export async function matchingRules<R extends Rule>(all: R[], subject: RuleSubject) {
  const matched: R[] = []
  const waiting: R[] = []
  for (const rule of all) {
    let asks = false
    const later = async () => {
      asks = true
      return false
    }
    const matches = await ruleMatches(rule, subject, later)
    if (matches) matched.push(rule)
    else if (asks) waiting.push(rule)
    if (matches && rule.stopProcessing) break
  }
  return { matched, waiting }
}
