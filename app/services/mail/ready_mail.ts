import config from '@adonisjs/core/services/config'
import Attachment from '#models/mail/attachment'
import Message from '#models/mail/message'
import {
  folderCounts,
  inboxOnly,
  listPage,
  mailState,
  loadFiles,
  wholeMessage,
} from '#services/mail/mailbox_view'
import { inviteFile, isInlineImage } from '#services/mail/message_presenter'

/** How many of the Inbox's newest messages come whole, so they open at once. */
const WHOLE_MESSAGES = 30
/** A message bigger than this waits until it's opened. */
const MAX_MESSAGE_CHARS = 400_000
/** And all of them together: this may go over a phone connection several times an hour. */
const MAX_TOTAL_CHARS = 3_000_000
/** Pictures inside a message are read from the database only up to this much. */
const MAX_PICTURE_BYTES = 256 * 1024

/**
 * What an iPhone keeps ready for when the app opens: the unified Inbox's first
 * page and its newest messages whole, the unread counts and the mail
 * accounts, in the shapes the app gets when it asks for each itself
 * (frontend/mail/lib/ready_mail.ts).
 *
 * Reading this changes nothing: messages stay unread, and pictures from
 * elsewhere aren't fetched (their senders would think it was opened).
 */
export async function readyMail(userId: number) {
  const limit = await inboxOnly(userId, 'inUnifiedInbox')
  const inbox = limit(Message.query()).orderBy('date', 'desc').orderBy('id', 'desc')
  const { listed, page } = await listPage(inbox, 1, config.get<number>('email.pageSize'))

  const messages = []
  let total = 0
  for (const message of listed.slice(0, WHOLE_MESSAGES)) {
    if ((message.htmlBody ?? '').length + message.textBody.length > MAX_MESSAGE_CHARS) continue
    // Kept encrypted, its files come once it's open: which it needs isn't known here.
    if (message.sealKey) await loadFiles(message)
    else if (!(await loadNeededAttachments(message))) continue
    const whole = await wholeMessage(message, 'never')
    const size = JSON.stringify(whole).length
    if (size > MAX_MESSAGE_CHARS) continue
    if (total + size > MAX_TOTAL_CHARS) break
    total += size
    messages.push(whole)
  }
  return {
    account: userId,
    state: await mailState(userId),
    ...(await folderCounts(userId)),
    inbox: page,
    messages,
  }
}

/**
 * Loads a message's attachments without reading files nobody asked for (they
 * can be 25 MB each): only the pictures shown inside it and an invite have
 * their content. False if that's too much to send ahead.
 */
async function loadNeededAttachments(message: Message) {
  const files = await Attachment.query()
    .where('messageId', message.id)
    .select('id', 'messageId', 'filename', 'contentType', 'size', 'contentId')
    .orderBy('id')
  const invite = inviteFile(files)
  const needed = files.filter((file) => file === invite || isInlineImage(file))
  if (needed.reduce((sum, file) => sum + file.size, 0) > MAX_PICTURE_BYTES) return false
  if (needed.length) {
    const contents = await Attachment.query()
      .whereIn(
        'id',
        needed.map((file) => file.id)
      )
      .select('id', 'content')
    const byId = new Map(contents.map((file) => [file.id, file.content]))
    for (const file of needed) file.content = byId.get(file.id)!
  }
  message.$setRelated('attachments', files as never)
  return true
}
