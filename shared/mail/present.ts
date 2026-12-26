/**
 * A whole message as the app shows it, made from what it says and its files:
 * by the server, or, for mail kept encrypted, by the device that opened it.
 */
import type { Address } from './addresses.js'
import type { Folder } from './folders.js'
import { parseInvite } from './ical.js'
import { type FileInfo, inviteFile, isInlineImage } from './files.js'
import { sanitizeComposedHtml, sanitizeMessageHtml } from './message_html.js'
import { parseListUnsubscribe } from './unsubscribe.js'

const INVITE_BYTES = 512 * 1024

export type PresentedFile = FileInfo & {
  id: number
  /** What's in it, for the files `shownInside` picks. Without it, one is only listed. */
  content?: Uint8Array | null
}

/** The files whose content is needed to show the message itself. */
export function shownInside<F extends FileInfo>(files: F[]) {
  const invite = inviteFile(files)
  return files.filter(
    (file) => isInlineImage(file) || (file === invite && file.size <= INVITE_BYTES)
  )
}

type InviteResponse = 'accepted' | 'tentative' | 'declined' | null

/** The meeting a message invites you to, if it carries one. */
export function inviteIn(folder: Folder, files: PresentedFile[], response: InviteResponse) {
  if (folder === 'drafts' || folder === 'sent') return null
  const file = inviteFile(files)
  if (!file?.content || file.size > INVITE_BYTES) return null
  const invite = parseInvite(new TextDecoder().decode(file.content))
  return invite ? { ...invite, response } : null
}

/**
 * How a mailing list's message can be unsubscribed from: one click (a POST
 * the server makes), an email Chatter sends, or a web page to open.
 */
export function unsubscribeIn(message: {
  listUnsubscribe: string | null
  listUnsubscribePost: boolean
}) {
  const options = parseListUnsubscribe(message.listUnsubscribe)
  if (options.web && message.listUnsubscribePost) {
    return { method: 'one-click' as const, target: new URL(options.web).hostname }
  }
  if (options.email) return { method: 'email' as const, target: options.email.address }
  if (options.web) return { method: 'web' as const, target: options.web }
  return null
}

function dataUrl(file: PresentedFile) {
  const bytes = file.content!
  let binary = ''
  // In pieces: a function takes only so many arguments.
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  }
  return `data:${file.contentType};base64,${btoa(binary)}`
}

export function presentMessage(
  message: {
    folder: Folder
    previousFolder: Folder | null
    inviteResponse: InviteResponse
    cc: Address[]
    bcc: Address[]
    replyTo: Address[]
    textBody: string
    htmlBody: string | null
    inReplyTo: string | null
    listUnsubscribe: string | null
    listUnsubscribePost: boolean
  },
  files: PresentedFile[],
  options: { remoteImages?: Map<string, string> } = {}
) {
  const byCid = new Map(
    files.filter((file) => file.contentId).map((file) => [file.contentId!, file])
  )
  const usedCids = new Set<string>()
  const html = message.htmlBody
    ? sanitizeMessageHtml(
        message.htmlBody,
        (cid) => {
          const file = byCid.get(cid)
          if (!file?.content || !isInlineImage(file)) return null
          usedCids.add(cid)
          return dataUrl(file)
        },
        (url) => options.remoteImages?.get(url) ?? null
      )
    : null
  const draft = message.folder === 'drafts'

  return {
    hasAttachments: files.length > 0,
    cc: message.cc,
    bcc: message.bcc,
    replyTo: message.replyTo,
    textBody: message.textBody,
    html: html?.html ?? null,
    blockedImages: html?.blockedImages ?? 0,
    // A draft's formatted text, for the editor (written in Chatter, so only its safe set).
    editHtml: draft ? sanitizeComposedHtml(message.htmlBody ?? '') || null : null,
    imagesShown: Boolean(options.remoteImages),
    unsubscribe: draft ? null : unsubscribeIn(message),
    invite: inviteIn(message.folder, files, message.inviteResponse),
    previousFolder: message.previousFolder,
    inReplyTo: message.inReplyTo,
    // Files shown inside the message aren't listed again below it.
    attachments: files
      .filter((file) => !file.contentId || !usedCids.has(file.contentId))
      .map((file) => ({
        id: file.id,
        filename: file.filename,
        contentType: file.contentType,
        size: file.size,
        inline: Boolean(file.contentId),
      })),
  }
}
