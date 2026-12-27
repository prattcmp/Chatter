/**
 * Reads a raw message (RFC 5322 and MIME) into what Chatter keeps of it: the
 * same as the server's own reader gives (app/services/mail/mail_store.ts).
 *
 * Mail breaks the rules in every way there is, so nothing here throws: what
 * can't be read is taken as it stands.
 */
import type { Address } from '../addresses.js'
import {
  type Headers,
  headerAddresses,
  headerText,
  readField,
  readHeaders,
  type Field,
} from './headers.js'
import { type Host, ascii, fromBase64, latin1 } from './host.js'

export type MailFile = {
  filename: string | null
  contentType: string
  contentId: string | null
  size: number
  content: Uint8Array
}

export type ReadMessage = {
  messageId: string | null
  inReplyTo: string | null
  references: string | null
  from: Address | null
  to: Address[]
  cc: Address[]
  bcc: Address[]
  replyTo: Address[]
  subject: string
  /** ISO 8601. Null when it has none that can be read. */
  date: string | null
  /** Null when it only came as HTML. */
  text: string | null
  html: string | null
  files: MailFile[]
  listUnsubscribe: string | null
  listUnsubscribePost: boolean
  /** For telling people from machines before answering by itself (vacation replies). */
  autoSubmitted: string | null
  precedence: string | null
  listId: string | null
}

type Decoder = Pick<Host, 'decode'>

/** Parts in parts in parts: deeper than this is an attack, not a message. */
const DEEPEST = 20
const MOST_PARTS = 1000

export function readMessage(raw: Uint8Array, host: Decoder): ReadMessage {
  const { headers, body } = splitPart(raw)
  const one = (name: string) => headers.get(name)?.[0]
  const people = (name: string) =>
    (headers.get(name) ?? []).flatMap((value) => headerAddresses(value, host))
  const ids = (name: string) => one(name)?.match(/<[^<>\s]+>/g) ?? []

  const found = new Parts(host)
  found.walk(headers, body, 0)
  const messageId = ids('message-id')[0] ?? (one('message-id') || null)
  return {
    messageId,
    inReplyTo: ids('in-reply-to')[0] ?? null,
    references: ids('references').join(' ') || null,
    from: people('from')[0] ?? people('sender')[0] ?? null,
    to: people('to'),
    cc: people('cc'),
    bcc: people('bcc'),
    replyTo: people('reply-to'),
    subject: headerText(one('subject') ?? '', host),
    date: readDate(one('date')),
    ...found.result(),
    listUnsubscribe: one('list-unsubscribe') ?? null,
    listUnsubscribePost: /list-unsubscribe=one-click/i.test(one('list-unsubscribe-post') ?? ''),
    autoSubmitted: one('auto-submitted') ?? null,
    precedence: one('precedence') ?? null,
    listId: one('list-id') ?? null,
  }
}

const ZONES: Record<string, string> = {
  UT: '+0000',
  GMT: '+0000',
  Z: '+0000',
  EST: '-0500',
  EDT: '-0400',
  CST: '-0600',
  CDT: '-0500',
  MST: '-0700',
  MDT: '-0600',
  PST: '-0800',
  PDT: '-0700',
}
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')

/** "Tue, 1 Dec 2026 09:30:00 +0100 (CET)" as ISO 8601. */
export function readDate(raw: string | undefined): string | null {
  const text = (raw ?? '').replace(/\([^()]*\)/g, ' ').trim()
  const match =
    /(\d{1,2})[\s-]+([a-z]{3})[a-z]*[\s-]+(\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([+-]\d{4}|[a-z]+)?/i.exec(
      text
    )
  if (!match) {
    const at = Date.parse(text)
    return Number.isNaN(at) ? null : new Date(at).toISOString()
  }
  const [, day, name, yearText, hour, minute, second = '0', zoneText = '+0000'] = match
  const month = MONTHS.indexOf(name.toLowerCase())
  if (month < 0) return null
  const year = Number(yearText) + (yearText.length > 2 ? 0 : Number(yearText) < 50 ? 2000 : 1900)
  const zone = /^[+-]/.test(zoneText) ? zoneText : (ZONES[zoneText.toUpperCase()] ?? '+0000')
  const offset = Number(zone.slice(0, 1) + '1') * (+zone.slice(1, 3) * 60 + +zone.slice(3))
  const at = Date.UTC(year, month, +day, +hour, +minute - offset, +second)
  return Number.isNaN(at) ? null : new Date(at).toISOString()
}

/* ---------------------------------- Parts --------------------------------- */

function splitPart(bytes: Uint8Array) {
  // The first empty line ends the headers.
  let at = 0
  while (at < bytes.length) {
    const end = bytes.indexOf(0x0a, at)
    if (end < 0) break
    if (end === at || (end === at + 1 && bytes[at] === 0x0d)) {
      return { headers: readHeaders(latin1(bytes.subarray(0, at))), body: bytes.subarray(end + 1) }
    }
    at = end + 1
  }
  return { headers: readHeaders(latin1(bytes)), body: bytes.subarray(bytes.length) }
}

/** The parts between a boundary's lines. Without the last one, what's left is the last part. */
export function splitMultipart(body: Uint8Array, boundary: string) {
  const mark = ascii(`--${boundary}`)
  const parts: Uint8Array[] = []
  let start = -1
  let line = 0
  while (line < body.length && parts.length < MOST_PARTS) {
    const next = body.indexOf(0x0a, line)
    const end = next < 0 ? body.length : next
    if (body[line] === 0x2d && startsWith(body, line, mark)) {
      const rest = latin1(body.subarray(line + mark.length, end)).trimEnd()
      if (rest === '' || rest === '--') {
        // The line break before a boundary belongs to the boundary.
        let last = line
        if (last > 0 && body[last - 1] === 0x0a) last--
        if (last > 0 && body[last - 1] === 0x0d) last--
        if (start >= 0) parts.push(body.subarray(start, Math.max(start, last)))
        if (rest === '--') return parts
        start = end + 1
      }
    }
    line = end + 1
  }
  if (start >= 0 && start < body.length) parts.push(body.subarray(start))
  return parts
}

function startsWith(bytes: Uint8Array, at: number, mark: Uint8Array) {
  if (at + mark.length > bytes.length) return false
  for (let i = 0; i < mark.length; i++) if (bytes[at + i] !== mark[i]) return false
  return true
}

function decodeBody(body: Uint8Array, encoding: string) {
  if (encoding === 'base64') return fromBase64(body)
  if (encoding === 'quoted-printable') return fromQuotedPrintable(body)
  return body
}

export function fromQuotedPrintable(body: Uint8Array) {
  const out = new Uint8Array(body.length)
  let length = 0
  const hex = (byte: number | undefined) => {
    const value = Number.parseInt(String.fromCharCode(byte ?? 0), 16)
    return Number.isNaN(value) ? -1 : value
  }
  /** Where the line's text ends so far: spaces after it were added on the way. */
  let solid = 0
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== 0x3d) {
      if (body[i] === 0x0d || body[i] === 0x0a) length = solid
      out[length++] = body[i]
      if (body[i] !== 0x20 && body[i] !== 0x09) solid = length
      continue
    }
    // "=" at a line's end joins it to the next one.
    let end = i + 1
    while (body[end] === 0x20 || body[end] === 0x09) end++
    if (body[end] === 0x0a || (body[end] === 0x0d && body[end + 1] === 0x0a)) {
      i = body[end] === 0x0a ? end : end + 1
      solid = length
      continue
    }
    const [high, low] = [hex(body[i + 1]), hex(body[i + 2])]
    if (high >= 0 && low >= 0) {
      out[length++] = high * 16 + low
      i += 2
    } else out[length++] = body[i]
    solid = length
  }
  return out.slice(0, length)
}

/** Lines wrapped for sending (RFC 3676) as the paragraphs they were. */
function unflow(text: string, delSp: boolean) {
  const out: string[] = []
  let open: string | null = null
  let depth = 0
  for (const line of text.split('\n')) {
    const quotes = /^>*/.exec(line)![0].length
    const said = line.slice(quotes).replace(/^ /, '')
    if (open !== null && quotes === depth && said !== '-- ') open += said
    else {
      if (open !== null) out.push(open)
      open = '>'.repeat(quotes) + (quotes ? ' ' : '') + said
      depth = quotes
    }
    if (said.endsWith(' ') && said !== '-- ') {
      if (delSp) open = open.slice(0, -1)
    } else {
      out.push(open)
      open = null
    }
  }
  if (open !== null) out.push(open)
  return out.join('\n')
}

class Parts {
  private host: Decoder
  private count = 0
  /** Text and HTML, in the order they came. A part that's there both ways is one entry. */
  private bodies: { text: string | null; html: string | null }[] = []
  private files: MailFile[] = []

  constructor(host: Decoder) {
    this.host = host
  }

  walk(headers: Headers, body: Uint8Array, depth: number) {
    if (depth > DEEPEST || ++this.count > MOST_PARTS) return
    const type = readField(headers.get('content-type')?.[0] ?? 'text/plain', this.host)
    if (type.value.startsWith('multipart/')) {
      const parts = splitMultipart(body, type.params.get('boundary') ?? '')
      if (type.value === 'multipart/alternative') return this.alternative(parts, depth)
      for (const part of parts) {
        const { headers: own, body: inner } = splitPart(part)
        this.walk(own, inner, depth + 1)
      }
      return
    }
    const disposition = readField(headers.get('content-disposition')?.[0], this.host)
    const encoding = (headers.get('content-transfer-encoding')?.[0] ?? '').trim().toLowerCase()
    const content = decodeBody(body, encoding)
    const filename = disposition.params.get('filename') ?? type.params.get('name') ?? null
    const isText = type.value === 'text/plain' || type.value === 'text/html' || !type.value
    if (isText && disposition.value !== 'attachment' && !filename) {
      this.text(type, content)
      return
    }
    const contentId = headers.get('content-id')?.[0]?.replace(/^<|>$/g, '').trim() || null
    this.files.push({
      filename: filename ?? (type.value === 'message/rfc822' ? 'message.eml' : null),
      contentType: type.value || 'application/octet-stream',
      contentId,
      size: content.length,
      content: content.slice(),
    })
  }

  /** The same thing in several forms: the plainest as text, the richest as HTML. */
  private alternative(parts: Uint8Array[], depth: number) {
    const outer = this.bodies
    this.bodies = []
    for (const part of parts) {
      const { headers, body } = splitPart(part)
      this.walk(headers, body, depth + 1)
    }
    const text = this.bodies.map((body) => body.text).filter((value) => value !== null)
    const html = this.bodies.map((body) => body.html).filter((value) => value !== null)
    this.bodies = outer
    if (!text.length && !html.length) return
    this.bodies.push({
      text: text.length ? text.join('\n') : null,
      html: html.length ? html.join('<br>\n') : null,
    })
  }

  private text(type: Field, content: Uint8Array) {
    const charset = type.params.get('charset')?.trim() || 'utf-8'
    const decoded = this.host.decode(content, charset).replace(/\r\n?/g, '\n')
    if (type.value === 'text/html') {
      this.bodies.push({ text: null, html: decoded })
      return
    }
    const flowed = type.params.get('format')?.toLowerCase() === 'flowed'
    const text = flowed
      ? unflow(decoded, type.params.get('delsp')?.toLowerCase() === 'yes')
      : decoded
    this.bodies.push({ text, html: null })
  }

  result() {
    const some = this.bodies.filter((body) => body.text?.trim() || body.html?.trim())
    const texts = some.map((body) => body.text)
    const hasHtml = some.some((body) => body.html !== null)
    return {
      // With a piece that's only there as HTML, all of it has to come from the HTML.
      text: texts.every((text) => text !== null) ? texts.join('\n').replace(/\n+$/, '\n') : null,
      html: hasHtml
        ? some.map((body) => body.html ?? asHtml(body.text ?? '')).join('<br>\n')
        : null,
      files: this.files,
    }
  }
}

const asHtml = (text: string) =>
  `<p>${text
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>')}</p>`
