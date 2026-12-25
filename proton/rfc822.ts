/**
 * Proton messages to RFC822 and back (go-proton-api's message_build.go and
 * message_encrypt.go): what IMAP clients download, and what gets imported
 * when they upload a message (APPEND).
 */
import { randomUUID } from 'node:crypto'
import * as qp from 'nodemailer/lib/qp'
import * as base64 from 'nodemailer/lib/base64'
import type * as openpgp from 'openpgp'
import type { ProtonAttachment, ProtonMessage } from './api.js'
import { decryptAttachment, decryptBody, encryptArmored } from './crypto.js'
import { parseFields, parseMime } from './mime.js'

const CRLF = '\r\n'

/** Header text with CRLF line ends and no trailing blank lines. */
function normalizeHeader(header: string) {
  return header.replace(/\r?\n/g, CRLF).replace(/(\r\n)+$/, '')
}

/** Header lines without the named fields (and their folded continuations). */
function withoutFields(header: string, drop: (name: string) => boolean) {
  const out: string[] = []
  let keep = true
  for (const line of normalizeHeader(header).split(CRLF)) {
    if (/^[ \t]/.test(line)) {
      if (keep) out.push(line)
      continue
    }
    const name = line
      .slice(0, Math.max(0, line.indexOf(':')))
      .trim()
      .toLowerCase()
    keep = !drop(name)
    if (keep && line) out.push(line)
  }
  return out.join(CRLF)
}

const isContentField = (name: string) => name.startsWith('content-') || name === 'mime-version'

/** RFC 2047 words for names that aren't plain ASCII. */
function encodeWord(text: string) {
  return /^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${Buffer.from(text).toString('base64')}?=`
}

function quoteParam(value: string) {
  return `"${encodeWord(value).replace(/["\\]/g, '\\$&')}"`
}

function rfc2822Date(seconds: number) {
  return new Date(seconds * 1000).toUTCString().replace('GMT', '+0000')
}

/** The outer header for a message Proton keeps as separate parts. */
function outerHeader(message: ProtonMessage) {
  let header = withoutFields(message.Header ?? '', isContentField)
  const fields = parseFields(header)
  const has = (name: string) => fields.some(([n]) => n === name)
  if (!has('date') || Number.isNaN(Date.parse(fields.find(([n]) => n === 'date')![1]))) {
    header = withoutFields(header, (n) => n === 'date')
    header += `${CRLF}Date: ${rfc2822Date(message.Time)}`
  }
  if (!has('message-id')) header += `${CRLF}Message-Id: <${message.ID}@protonmail.internalid>`
  if (!has('subject')) header += `${CRLF}Subject: ${encodeWord(message.Subject ?? '')}`
  return `${header.replace(/^\r\n/, '')}${CRLF}X-Pm-Internal-Id: ${message.ID}${CRLF}MIME-Version: 1.0`
}

function textPart(body: Uint8Array, mimeType: string) {
  const text = Buffer.from(body)
  const charset = isUtf8(text) ? '; charset=utf-8' : ''
  return (
    `Content-Type: ${mimeType}${charset}${CRLF}` +
    `Content-Transfer-Encoding: quoted-printable${CRLF}${CRLF}` +
    qp.wrap(qp.encode(text), 76).replace(/\r?\n/g, CRLF)
  )
}

function isUtf8(buffer: Buffer) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    return true
  } catch {
    return false
  }
}

function attachmentPart(attachment: ProtonAttachment, data: Uint8Array) {
  const name = attachment.Name || 'attachment'
  const lines: string[] = []
  const extra = attachment.Headers ?? {}
  const contentId = extra['content-id'] ?? extra['Content-Id'] ?? extra['Content-ID']
  if (contentId) lines.push(`Content-Id: ${[contentId].flat()[0]}`)
  lines.push(
    `Content-Type: ${attachment.MIMEType || 'application/octet-stream'}; name=${quoteParam(name)}`
  )
  const disposition = attachment.Disposition === 'inline' ? 'inline' : 'attachment'
  lines.push(`Content-Disposition: ${disposition}; filename=${quoteParam(name)}`)
  if (attachment.MIMEType === 'message/rfc822') {
    return `${lines.join(CRLF)}${CRLF}${CRLF}${Buffer.from(data).toString('latin1')}`
  }
  lines.push('Content-Transfer-Encoding: base64')
  return `${lines.join(CRLF)}${CRLF}${CRLF}${base64.wrap(base64.encode(Buffer.from(data)), 76).replace(/\r?\n/g, CRLF)}`
}

function multipart(subtype: string, parts: string[]) {
  const boundary = randomUUID().replace(/-/g, '')
  const head = `Content-Type: multipart/${subtype}; boundary="${boundary}"`
  const body =
    parts.map((p) => `--${boundary}${CRLF}${p}${CRLF}`).join('') + `--${boundary}--${CRLF}`
  return `${head}${CRLF}${CRLF}${body}`
}

/**
 * The message as RFC822. `attachmentData` fetches an attachment's
 * encrypted data packet (only called when the message has attachments).
 */
export async function buildRfc822(
  message: ProtonMessage,
  keys: openpgp.PrivateKey[],
  attachmentData: (id: string) => Promise<Uint8Array>
) {
  const body = await decryptBody(message.Body, keys)

  // PGP/MIME, and messages imported whole: the body is a MIME entity of its own.
  if (message.MIMEType === 'multipart/mixed') {
    const inner = parseMime(Buffer.from(body))
    const innerNames = new Set(inner.fields.map(([n]) => n))
    const outer = withoutFields(message.Header ?? '', (n) => isContentField(n) || innerNames.has(n))
    const innerHeader = normalizeHeader(inner.header.toString('latin1'))
    const head = [outer, innerHeader].filter(Boolean).join(CRLF)
    return Buffer.concat([Buffer.from(`${head}${CRLF}${CRLF}`, 'latin1'), inner.body])
  }

  const mimeType = message.MIMEType === 'text/plain' ? 'text/plain' : 'text/html'
  const files = await Promise.all(
    (message.Attachments ?? []).map(async (attachment) => ({
      attachment,
      data: await decryptAttachment(
        attachment.KeyPackets,
        await attachmentData(attachment.ID),
        keys
      ),
    }))
  )
  const inline = files.filter((f) => f.attachment.Disposition === 'inline')
  const attached = files.filter((f) => f.attachment.Disposition !== 'inline')

  let content = textPart(body, mimeType)
  if (inline.length) {
    content = multipart('related', [
      content,
      ...inline.map((f) => attachmentPart(f.attachment, f.data)),
    ])
  }
  if (attached.length) {
    content = multipart('mixed', [
      content,
      ...attached.map((f) => attachmentPart(f.attachment, f.data)),
    ])
  }
  return Buffer.from(`${outerHeader(message)}${CRLF}${content}`, 'utf8')
}

/**
 * A message to import, encrypted whole as PGP/MIME (go-proton-api's
 * encryptFull), with the outer header Proton reads its metadata from.
 */
export async function encryptForImport(literal: Buffer, key: openpgp.PrivateKey) {
  const armored = await encryptArmored(new Uint8Array(literal), key)
  const keep = [
    'message-id',
    'from',
    'to',
    'subject',
    'date',
    'received',
    'cc',
    'in-reply-to',
    'references',
  ]
  const rawHeader = normalizeHeader(parseMime(literal).header.toString('latin1'))
  const header = withoutFields(rawHeader, (name) => !keep.includes(name))
  const boundary = randomUUID().replace(/-/g, '')
  const out =
    `${header}${header ? CRLF : ''}MIME-Version: 1.0${CRLF}` +
    `Content-Type: multipart/encrypted; boundary="${boundary}"; protocol="application/pgp-encrypted"${CRLF}${CRLF}` +
    `--${boundary}${CRLF}Content-Description: PGP/MIME version identification${CRLF}` +
    `Content-Type: application/pgp-encrypted${CRLF}${CRLF}Version: 1${CRLF}` +
    `--${boundary}${CRLF}Content-Description: OpenPGP encrypted message${CRLF}` +
    `Content-Disposition: inline; filename=encrypted.asc${CRLF}` +
    `Content-Type: application/octet-stream; name="encrypted.asc"${CRLF}${CRLF}` +
    `${armored.replace(/\r?\n/g, CRLF)}${CRLF}--${boundary}--${CRLF}`
  return new Uint8Array(Buffer.from(out, 'latin1'))
}
