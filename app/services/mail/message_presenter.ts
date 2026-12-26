import type Message from '#models/mail/message'
import type Attachment from '#models/mail/attachment'
import { sanitizeComposedHtml, sanitizeMessageHtml } from '#services/mail/message_html'
import { parseListUnsubscribe } from '#shared/mail/unsubscribe'
import { parseInvite } from '#services/mail/ical'

/** Pictures sent inside a message up to this size are shown in it (as data: URLs). */
const INLINE_IMAGE_BYTES = 2 * 1024 * 1024

/** Whether a file is a picture shown inside its message, rather than listed below it. */
export function isInlineImage(file: Attachment) {
  return (
    Boolean(file.contentId) &&
    file.size <= INLINE_IMAGE_BYTES &&
    file.contentType.startsWith('image/')
  )
}

/** A calendar file sent with a message (an invite), if there is one. */
export function inviteFile(attachments: Attachment[]) {
  return (
    attachments.find(
      (file) =>
        /^(text\/calendar|application\/ics)/i.test(file.contentType) ||
        file.filename.toLowerCase().endsWith('.ics')
    ) ?? null
  )
}

/** The meeting a message invites you to, if it carries one. */
export function inviteOf(message: Message) {
  if (message.folder === 'drafts' || message.folder === 'sent') return null
  const file = inviteFile(message.attachments ?? [])
  if (!file || file.size > 512 * 1024) return null
  const invite = parseInvite(Buffer.from(file.content).toString('utf8'))
  if (!invite) return null
  return { ...invite, response: message.inviteResponse ?? null }
}

/** A message as the list shows it. */
export function listItem(message: Message) {
  return {
    id: message.id,
    folder: message.folder,
    mailAccountId: message.mailAccountId ?? null,
    from: message.from,
    to: message.to,
    subject: message.subject,
    snippet: message.snippet,
    isRead: message.isRead,
    isStarred: message.isStarred,
    flagColor: message.isStarred ? (message.flagColor ?? 'red') : null,
    labelIds: (message.$extras.labelIds as number[] | undefined) ?? [],
    customFolderId: message.customFolderId ?? null,
    hasAttachments: Number(message.$extras.attachments_count ?? 0) > 0,
    date: message.date.toISO(),
    sendAt: message.sendAt?.toISO() ?? null,
    sendError: message.sendError ?? null,
    snoozedUntil: message.snoozedUntil?.toISO() ?? null,
    isMuted: Boolean(message.isMuted),
  }
}

/**
 * How a mailing list's message can be unsubscribed from: one click (a POST
 * the server makes), an email Chatter sends, or a web page to open.
 */
export function unsubscribeOption(message: Message) {
  const options = parseListUnsubscribe(message.listUnsubscribe)
  if (options.web && message.listUnsubscribePost) {
    return { method: 'one-click' as const, target: new URL(options.web).hostname }
  }
  if (options.email) return { method: 'email' as const, target: options.email.address }
  if (options.web) return { method: 'web' as const, target: options.web }
  return null
}

function attachmentInfo(file: Attachment) {
  return {
    id: file.id,
    filename: file.filename,
    contentType: file.contentType,
    size: file.size,
    inline: Boolean(file.contentId),
  }
}

/**
 * A whole message, for reading or editing. HTML is cleaned here (see
 * sanitizeMessageHtml); pictures sent inside it become data: URLs, so the
 * app can show them without asking the server again.
 */
export function fullMessage(
  message: Message,
  options: { remoteImages?: Map<string, string> } = {}
) {
  const attachments = message.attachments ?? []
  const byCid = new Map(
    attachments.filter((file) => file.contentId).map((file) => [file.contentId!, file])
  )
  const usedCids = new Set<string>()
  const html = message.htmlBody
    ? sanitizeMessageHtml(
        message.htmlBody,
        (cid) => {
          const file = byCid.get(cid)
          if (!file || !isInlineImage(file)) return null
          usedCids.add(cid)
          return `data:${file.contentType};base64,${Buffer.from(file.content).toString('base64')}`
        },
        (url) => options.remoteImages?.get(url) ?? null
      )
    : null

  return {
    ...listItem(message),
    hasAttachments: attachments.length > 0,
    cc: message.cc,
    bcc: message.bcc,
    replyTo: message.replyTo,
    textBody: message.textBody,
    html: html?.html ?? null,
    blockedImages: html?.blockedImages ?? 0,
    // A draft's formatted text, for the editor (written in Chatter, so only its safe set).
    editHtml:
      message.folder === 'drafts' ? sanitizeComposedHtml(message.htmlBody ?? '') || null : null,
    imagesShown: Boolean(options.remoteImages),
    unsubscribe: message.folder === 'drafts' ? null : unsubscribeOption(message),
    invite: inviteOf(message),
    previousFolder: message.previousFolder,
    inReplyTo: message.inReplyTo,
    // Files shown inside the message aren't listed again below it.
    attachments: attachments
      .filter((file) => !file.contentId || !usedCids.has(file.contentId))
      .map(attachmentInfo),
  }
}
