import { DateTime } from 'luxon'
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser'
import db from '@adonisjs/lucid/services/db'
import type { Address } from '#shared/mail/addresses'
import type { Folder } from '#shared/mail/folders'
import type { FlagColor } from '#shared/mail/flags'
import Message, { type MessageSource } from '#models/mail/message'
import { htmlToText, snippetOf } from '#shared/mail/message_html'
import ContactsService from '#services/mail/contacts_service'
import RulesService from '#services/mail/rules_service'
import ImapWriter from '#services/mail/imap_writer'
import VacationService from '#services/mail/vacation_service'
import MailSeal from '#services/mail/mail_seal'

export type StoreOptions = {
  folder: Folder
  source: MessageSource
  isRead?: boolean
  isStarred?: boolean
  flagColor?: FlagColor | null
  /** With folder "custom": which of the user's folders. */
  customFolderId?: number | null
  /** Where it is on an IMAP account's server. */
  mailAccountId?: number | null
  imapPath?: string | null
  imapUid?: number
  /** Bytes it took to bring in (counts toward MailQuota). */
  rawSize?: number
  /** New mail in the Inbox goes through the user's rules (default: yes). */
  runRules?: boolean
  /**
   * Older mail brought in from the server's history (MailSyncService.backfill):
   * not new, so no rules and, above all, no vacation reply to old senders.
   */
  history?: boolean
}

/**
 * Messages of one conversation share a key: the first Message-ID in its
 * References (the thread's start), else the one it replies to, else its own.
 */
export function threadKeyFor(
  messageId: string | null,
  inReplyTo: string | null,
  references: string | null
) {
  const first = references?.trim().split(/\s+/)[0]
  return (first || inReplyTo || messageId || null)?.slice(0, 998) ?? null
}

/** Larger files are left off the message (with a note in the body). */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

function addresses(field: AddressObject | AddressObject[] | undefined): Address[] {
  const groups = Array.isArray(field) ? field : field ? [field] : []
  const list: Address[] = []
  const walk = (entries: AddressObject['value']) => {
    for (const entry of entries) {
      if (entry.group) walk(entry.group)
      else if (entry.address) {
        list.push({ name: entry.name ?? '', address: entry.address.toLowerCase() })
      }
    }
  }
  for (const group of groups) walk(group.value)
  return list
}

/** A header's value as sent (unfolded), or null. */
function headerValue(parsed: ParsedMail, name: string) {
  const line = parsed.headerLines?.find((entry) => entry.key === name)?.line
  if (!line) return null
  return line
    .slice(line.indexOf(':') + 1)
    .replace(/\r?\n[ \t]+/g, ' ')
    .trim()
}

function referencesOf(parsed: ParsedMail) {
  const value = parsed.references
  if (!value) return null
  return Array.isArray(value) ? value.join(' ') : value
}

/**
 * Files a raw message (RFC 5322, as IMAP or SMTP hands it over) into one
 * of a user's folders. A message already in that folder (same Message-ID)
 * isn't added twice, so fetching again is harmless. Returns the message,
 * or null when it was already there.
 */
export async function storeRawMessage(userId: number, raw: Buffer | string, options: StoreOptions) {
  const parsed = await simpleParser(raw, { skipImageLinks: true, skipTextLinks: true })
  return storeParsedMessage(userId, parsed, { rawSize: Buffer.byteLength(raw), ...options })
}

export async function storeParsedMessage(
  userId: number,
  parsed: ParsedMail,
  options: StoreOptions
) {
  // Kept encrypted, a message is only known by a hash of its Message-ID.
  // While older mail is still being sealed, some are known by the ID itself.
  const sealed = Boolean(await MailSeal.keyOf(userId))
  const known = (value: string) => (sealed ? [value, MailSeal.hash(userId, value)] : [value])
  if (parsed.messageId) {
    const query = Message.query()
      .where('userId', userId)
      .where('folder', options.folder)
      .whereIn('messageId', known(parsed.messageId))
    if (options.folder === 'custom') query.where('customFolderId', options.customFolderId ?? 0)
    const existing = await query.first()
    if (existing) {
      // Already here (sent or moved here from Chatter): now it's
      // known where it is on the server too.
      if (options.imapUid && options.mailAccountId && !existing.imapUid) {
        existing.merge({
          mailAccountId: options.mailAccountId,
          imapPath: options.imapPath ?? null,
          imapUid: options.imapUid,
        })
        await existing.save()
      }
      return null
    }
  }

  const from = addresses(parsed.from)[0] ?? null
  const html = typeof parsed.html === 'string' ? parsed.html : null
  const text = parsed.text ?? (html ? htmlToText(html) : '')
  const tooLarge = parsed.attachments.filter((file) => file.size > MAX_ATTACHMENT_BYTES)
  const note = tooLarge.length
    ? `\n\n[Chatter left out ${tooLarge.length === 1 ? 'a file' : `${tooLarge.length} files`} over 25 MB: ${tooLarge.map((f) => f.filename ?? 'unnamed').join(', ')}]`
    : ''

  const references = referencesOf(parsed)
  const threadKey = threadKeyFor(parsed.messageId ?? null, parsed.inReplyTo ?? null, references)
  const listUnsubscribe = headerValue(parsed, 'list-unsubscribe')
  // A reply in a conversation that was muted skips the Inbox.
  const muted =
    options.folder === 'inbox' && threadKey
      ? Boolean(
          await Message.query()
            .where('userId', userId)
            .whereIn('threadKey', known(threadKey))
            .where('isMuted', true)
            .first()
        )
      : false
  const stored = await db.transaction(async (trx) => {
    const message = new Message().useTransaction(trx)
    message.fill({
      userId,
      folder: options.folder,
      messageId: parsed.messageId ?? null,
      inReplyTo: parsed.inReplyTo ?? null,
      references,
      threadKey,
      fromName: from?.name || null,
      fromAddress: from?.address ?? null,
      to: addresses(parsed.to),
      cc: addresses(parsed.cc),
      bcc: addresses(parsed.bcc),
      replyTo: addresses(parsed.replyTo),
      subject: (parsed.subject ?? '').slice(0, 998),
      textBody: text + note,
      htmlBody: html,
      snippet: snippetOf(text),
      isRead: options.isRead ?? false,
      isStarred: options.isStarred ?? false,
      flagColor: options.isStarred ? (options.flagColor ?? 'red') : null,
      source: options.source,
      mailAccountId: options.mailAccountId ?? null,
      imapPath: options.imapPath ?? null,
      imapUid: options.imapUid ?? null,
      rawSize: options.rawSize ?? 0,
      isMuted: muted,
      customFolderId: options.folder === 'custom' ? (options.customFolderId ?? null) : null,
      listUnsubscribe: listUnsubscribe?.slice(0, 5000) ?? null,
      listUnsubscribePost: /list-unsubscribe=one-click/i.test(
        headerValue(parsed, 'list-unsubscribe-post') ?? ''
      ),
      date: parsed.date ? DateTime.fromJSDate(parsed.date) : DateTime.now(),
    })
    await message.save()

    for (const file of parsed.attachments) {
      if (file.size > MAX_ATTACHMENT_BYTES) continue
      await message.related('attachments').create({
        filename: (file.filename ?? 'attachment').slice(0, 255),
        contentType: file.contentType || 'application/octet-stream',
        size: file.size,
        contentId: file.cid ?? null,
        content: file.content,
      })
    }
    return message
  })

  if (options.folder !== 'sent' && options.folder !== 'drafts') {
    await ContactsService.recordReceived(userId, stored.from)
  }
  if (muted) {
    // Straight to Archive (on its IMAP server too), without going through rules.
    stored.folder = 'archive'
    await stored.save()
    ImapWriter.queueSync(stored, { moved: true })
    return stored
  }
  // Older mail from the server's history isn't new: it goes through nothing.
  if (options.history) return stored
  if (options.folder === 'inbox' && options.runRules !== false) RulesService.queue(stored)
  // After the rules (background jobs run in order): a rule may move it out of the Inbox.
  if (options.folder === 'inbox' && options.source !== 'composed') {
    VacationService.queue(stored, {
      autoSubmitted: headerValue(parsed, 'auto-submitted'),
      precedence: headerValue(parsed, 'precedence'),
      listId: headerValue(parsed, 'list-id'),
    })
  }
  return stored
}
