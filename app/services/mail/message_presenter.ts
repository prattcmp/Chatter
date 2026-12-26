import type Message from '#models/mail/message'
import type Attachment from '#models/mail/attachment'
import { inviteIn, presentMessage, unsubscribeIn, type PresentedFile } from '#shared/mail/present'
import {
  SEALED_SUBJECT,
  type SealedFile,
  type SealedMessage,
  type SealedSummary,
} from '#shared/mail/sealed'

export { inviteFile, isInlineImage } from '#shared/mail/files'

const presentedFile = (file: Attachment): PresentedFile => ({
  id: file.id,
  filename: file.filename,
  contentType: file.contentType,
  size: file.size,
  contentId: file.contentId,
  content: file.content,
})

/** The meeting a message invites you to, if it carries one. */
export const inviteOf = (message: Message) =>
  inviteIn(
    message.folder,
    (message.attachments ?? []).map(presentedFile),
    message.inviteResponse ?? null
  )

export const unsubscribeOption = (message: Message) => unsubscribeIn(message)

/**
 * A message as the list shows it. One kept encrypted goes out as it's kept,
 * even if it's open here: the app opens it (frontend/mail/lib/sealed.ts).
 */
export function listItem(message: Message) {
  const shown = message.sealKey
    ? { from: null, to: [], subject: SEALED_SUBJECT, snippet: '', sealed: sealedSummary(message) }
    : {
        from: message.from,
        to: message.to,
        subject: message.subject,
        snippet: message.snippet,
      }
  return {
    id: message.id,
    folder: message.folder,
    mailAccountId: message.mailAccountId ?? null,
    ...shown,
    isRead: message.isRead,
    isStarred: message.isStarred,
    flagColor: message.isStarred ? (message.flagColor ?? 'red') : null,
    labelIds: (message.$extras.labelIds as number[] | undefined) ?? [],
    customFolderId: message.customFolderId ?? null,
    hasAttachments: Number(message.$extras.attachments_count ?? 0) > 0,
    date: message.date.toISO(),
    sendAt: message.sendAt?.toISO() ?? null,
    sendError: message.sendError ?? null,
    /** Sent by one of the person's devices: whether one has begun, or can't tell how it ended. */
    ...(message.sendBy === 'devices' && {
      sending: message.sendUnsureAt ? 'unsure' : message.sendClaim ? 'sending' : 'waiting',
    }),
    snoozedUntil: message.snoozedUntil?.toISO() ?? null,
    isMuted: Boolean(message.isMuted),
  }
}

export function sealedSummary(message: Message, { text = false } = {}): SealedSummary {
  return {
    key: message.sealKey!,
    salt: message.sealSalt!,
    head: message.sealedHead!,
    ...(text && { text: message.sealedText! }),
  }
}

/** A file as the app lists it; one kept encrypted, for the app to open. */
export function sealedFile(file: Attachment): SealedFile | null {
  if (!file.sealKey) return null
  return {
    id: file.id,
    size: file.size,
    sealed: { key: file.sealKey, salt: file.sealSalt!, meta: file.sealedMeta! },
  }
}

/**
 * A whole message, for reading or editing. HTML is cleaned here (see
 * sanitizeMessageHtml); pictures sent inside it become data: URLs, so the
 * app can show them without asking the server again. For one kept encrypted
 * the app does all that, once it has opened it.
 */
export function fullMessage(
  message: Message,
  options: { remoteImages?: Map<string, string> } = {}
) {
  const attachments = message.attachments ?? []
  if (!message.sealKey) {
    return {
      ...listItem(message),
      ...presentMessage(message, attachments.map(presentedFile), options),
    }
  }
  const sealed: SealedMessage = {
    ...sealedSummary(message),
    text: message.sealedText!,
    body: message.sealedBody!,
    files: attachments.map(sealedFile).filter((file): file is SealedFile => file !== null),
  }
  return {
    ...listItem(message),
    hasAttachments: attachments.length > 0,
    cc: [],
    bcc: [],
    replyTo: [],
    textBody: '',
    html: null,
    blockedImages: 0,
    editHtml: null,
    imagesShown: false,
    unsubscribe: null,
    invite: null,
    inviteResponse: message.inviteResponse ?? null,
    previousFolder: message.previousFolder,
    inReplyTo: null,
    attachments: [],
    sealed,
  }
}
