/**
 * Writes the message that goes out: headers, text and HTML, pictures inside
 * it and files. Every line is ASCII and short enough for any server.
 */
import { type Address, formatAddress } from '../addresses.js'
import { ascii, base64, joinBytes } from './host.js'

export type OutgoingFile = {
  filename: string
  contentType: string
  contentId: string | null
  content: Uint8Array
}

export type Outgoing = {
  from: Address
  to: Address[]
  cc: Address[]
  /** Only for a provider that takes who gets it from the message itself, and removes this line. */
  bcc?: Address[]
  replyTo: Address[]
  subject: string
  text: string
  html: string
  /** With its angle brackets. */
  messageId: string
  inReplyTo: string | null
  references: string | null
  date: Date
  files: OutgoingFile[]
}

const utf8 = (text: string) => new TextEncoder().encode(text)
const CRLF = '\r\n'

/** `boundary` makes the lines that keep parts apart: something no text has in it. */
export function writeMessage(message: Outgoing, boundary: () => string): Uint8Array {
  // Bcc isn't written: the people in it only go in the envelope (`bcc` says when it is).
  const headers = [
    ['From', addressList([message.from])],
    ['To', addressList(message.to)],
    ['Cc', addressList(message.cc)],
    ['Bcc', addressList(message.bcc ?? [])],
    ['Reply-To', addressList(message.replyTo)],
    ['Subject', encodeText(clean(message.subject), 'Subject: '.length)],
    ['Message-ID', clean(message.messageId)],
    ['In-Reply-To', clean(message.inReplyTo ?? '')],
    ['References', foldIds(clean(message.references ?? ''))],
    ['Date', dateHeader(message.date)],
    ['MIME-Version', '1.0'],
  ]
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}: ${value}${CRLF}`)
    .join('')

  const inside = message.files.filter((file) => file.contentId && isPictureIn(message.html, file))
  const beside = message.files.filter((file) => !inside.includes(file))
  let body = multipart('alternative', boundary(), [
    textPart('plain', message.text),
    textPart('html', message.html),
  ])
  if (inside.length) {
    body = multipart('related', boundary(), [body, ...inside.map((f) => filePart(f, 'inline'))])
  }
  if (beside.length) {
    body = multipart('mixed', boundary(), [body, ...beside.map((f) => filePart(f, 'attachment'))])
  }
  return joinBytes([ascii(headers), body])
}

const isPictureIn = (html: string, file: OutgoingFile) =>
  file.contentType.startsWith('image/') &&
  html.includes(`cid:${file.contentId!.replace(/^<|>$/g, '')}`)

/** Nothing in a header may start another one. */
const clean = (text: string) =>
  text
    .replace(/[\r\n\t\0]+/g, ' ')
    .replace(/\p{Cc}/gu, '')
    .trim()

const foldIds = (ids: string) => ids.split(/\s+/).filter(Boolean).join(`${CRLF} `)

/** Always in UTC, so it doesn't say which time zone the phone is in. */
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
function dateHeader(date: Date) {
  const two = (value: number) => String(value).padStart(2, '0')
  return (
    `${DAYS[date.getUTCDay()]}, ${two(date.getUTCDate())} ${MONTHS[date.getUTCMonth()]} ` +
    `${date.getUTCFullYear()} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:` +
    `${two(date.getUTCSeconds())} +0000`
  )
}

/** Text for a header: as it is, or in encoded words (RFC 2047) of at most 75 characters. */
export function encodeText(text: string, before = 0) {
  if (!/[^\x20-\x7e]/.test(text) && !text.includes('=?') && !/\S{900}/.test(text)) {
    return fold(text, before)
  }
  const words: string[] = []
  let chunk = ''
  // 45 bytes are 60 characters of base64, with 12 around them.
  for (const char of text) {
    if (utf8(chunk + char).length > 45) {
      words.push(chunk)
      chunk = ''
    }
    chunk += char
  }
  if (chunk) words.push(chunk)
  return words.map((word) => `=?UTF-8?B?${base64(utf8(word))}?=`).join(`${CRLF} `)
}

/** Breaks a long header at its spaces. */
function fold(text: string, before: number) {
  let out = ''
  let length = before
  for (const word of text.split(/(?= )/)) {
    if (length + word.length > 76 && length > 1 && word.trim()) {
      out += CRLF
      length = 0
    }
    out += word
    length += word.length
  }
  return out
}

function addressList(list: Address[]) {
  return list
    .map(({ name, address }) => {
      const to = clean(address)
      if (!name) return to
      const label = clean(name)
      return /[^\x20-\x7e]/.test(label) || label.includes('=?')
        ? `${encodeText(label)}${CRLF} <${to}>`
        : formatAddress({ name: label, address: to })
    })
    .join(`,${CRLF} `)
}

/* ---------------------------------- Parts --------------------------------- */

function multipart(kind: 'alternative' | 'related' | 'mixed', mark: string, parts: Uint8Array[]) {
  const between = ascii(`${CRLF}--${mark}${CRLF}`)
  return joinBytes([
    ascii(`Content-Type: multipart/${kind}; boundary="${mark}"${CRLF}`),
    ...parts.flatMap((part) => [between, part]),
    ascii(`${CRLF}--${mark}--${CRLF}`),
  ])
}

const textPart = (kind: 'plain' | 'html', text: string) =>
  ascii(
    `Content-Type: text/${kind}; charset=utf-8${CRLF}` +
      `Content-Transfer-Encoding: quoted-printable${CRLF}${CRLF}` +
      quotedPrintable(text)
  )

function filePart(file: OutgoingFile, disposition: 'inline' | 'attachment') {
  const type = /^[\w.+-]+\/[\w.+-]+(; ?[\w-]+=[\w.-]+)*$/.test(file.contentType)
    ? file.contentType
    : 'application/octet-stream'
  const id = clean(file.contentId ?? '').replace(/^<|>$/g, '')
  const head = [
    `Content-Type: ${type}`,
    `Content-Transfer-Encoding: base64`,
    `Content-Disposition: ${disposition};${fileName(clean(file.filename) || 'attachment')}`,
    ...(id && disposition === 'inline' ? [`Content-ID: <${id}>`] : []),
  ]
  const lines = base64(file.content).replace(/.{76}(?=.)/g, `$&${CRLF}`)
  return ascii(`${head.join(CRLF)}${CRLF}${CRLF}${lines}`)
}

/** A file's name as a parameter, in pieces when it's long or not plain ASCII (RFC 2231). */
function fileName(name: string) {
  if (/^[\x20-\x7e]{1,60}$/.test(name)) {
    return `${CRLF} filename="${name.replace(/["\\]/g, '\\$&')}"`
  }
  const encoded = [...name].map((char) =>
    /[A-Za-z0-9._-]/.test(char)
      ? char
      : [...utf8(char)].map((b) => `%${b.toString(16).toUpperCase().padStart(2, '0')}`).join('')
  )
  const pieces: string[] = ["utf-8''"]
  for (const char of encoded) {
    if (pieces[pieces.length - 1].length + char.length > 60) pieces.push('')
    pieces[pieces.length - 1] += char
  }
  if (pieces.length === 1) return `${CRLF} filename*=${pieces[0]}`
  return pieces.map((piece, i) => `${CRLF} filename*${i}*=${piece}`).join(';')
}

export function quotedPrintable(text: string) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  return lines
    .map((line) => {
      const out: string[] = ['']
      const bytes = utf8(line)
      for (let i = 0; i < bytes.length; i++) {
        const byte = bytes[i]
        const last = i === bytes.length - 1
        const plain =
          (byte > 0x20 && byte < 0x7f && byte !== 0x3d) || ((byte === 0x20 || byte === 9) && !last)
        const piece = plain
          ? String.fromCharCode(byte)
          : `=${byte.toString(16).toUpperCase().padStart(2, '0')}`
        // Room for the "=" that joins it to the next line.
        if (out[out.length - 1].length + piece.length > 75) out.push('')
        out[out.length - 1] += piece
      }
      return out.join(`=${CRLF}`)
    })
    .join(CRLF)
}
