/**
 * Writing mail without the server reading it, for people with a mailbox that
 * only their devices fetch and send from. Drafts are sealed here before
 * they're saved, and sent from here (device_mail.ts). What the server does
 * for other drafts (DraftsController), this does on the device: the quote, the
 * recipients of a reply, the signature, the plain text.
 */
import { formatAddressList, parseAddressList } from '@shared/mail/addresses'
import {
  forwardSubject,
  forwarded,
  quote,
  replyRecipients,
  replySubject,
  withSignature,
} from '@shared/mail/compose'
import { textToComposedHtml } from '@shared/mail/compose_html'
import type { SealedBody } from '@shared/e2ee/mail'
import { randomBytes, toB64 } from '@shared/e2ee/bytes'
import type { OutgoingDraft } from '@shared/mail/device/jobs'
import { Sealer } from '@shared/mail/device/seal_message'
import type { SealedFile } from '@shared/mail/sealed'
import { appState as app } from '~/lib/app_state'
import { appState, type AccountSummary } from '~/mail/lib/app_state'
import { heldHere, holdHere, letGoHere, signedInHere } from '~/mail/lib/device_mail'
import { mailKeys, mailLock } from '~/mail/lib/encryption_state'
import { ApiError, api, request } from '~/mail/lib/http'
import { type OpenedParts, openReply, openedFileContent, openedParts } from '~/mail/lib/sealed'
import type { AttachmentInfo, DraftFields, FullMessage, ReplyMode } from '~/mail/lib/mail'

const accounts = () => appState.mail?.accounts ?? []
const byId = (id: number | null | undefined) => accounts().find((account) => account.id === id)

let sealer: { keyId: string; sealer: Sealer } | null = null
function seal() {
  const keys = mailKeys.value
  if (!keys) throw new Error('Unlock your encryption keys first.')
  if (sealer?.keyId !== keys.id) {
    sealer = {
      keyId: keys.id,
      sealer: new Sealer({ publicKey: keys.public, hashKey: keys.hashKey }),
    }
  }
  return sealer.sealer
}

/* ---------------------------------- Saving --------------------------------- */

/** The conversation each open draft belongs to, which the form knows nothing of. */
type Thread = Pick<SealedBody, 'inReplyTo' | 'references'>
const threads = new Map<number, Thread>()

async function threadOf(id: number) {
  const known = threads.get(id)
  if (known) return known
  const { body } = await openedParts(id)
  const thread = { inReplyTo: body.inReplyTo, references: body.references }
  threads.set(id, thread)
  return thread
}

function addresses(fields: Partial<DraftFields>) {
  const errors: { field: string; message: string }[] = []
  const list = (field: 'to' | 'cc' | 'bcc') => {
    const { addresses: found, invalid } = parseAddressList(fields[field] ?? '')
    if (invalid.length) errors.push({ field, message: `Check this address: ${invalid[0]}` })
    return found
  }
  const all = { to: list('to'), cc: list('cc'), bcc: list('bcc') }
  // As the server's own answer: the form shows it under the field.
  if (errors.length) throw new ApiError(422, { errors })
  return all
}

async function contents(fields: Partial<DraftFields>, thread: Thread, messageId: string | null) {
  // The HTML cleaner: only once something is written.
  const { composedHtmlToText, sanitizeComposedHtml, snippetOf } =
    await import('@shared/mail/message_html')
  const account = byId(fields.from)
  const html = sanitizeComposedHtml(fields.html ?? '')
  const text = composedHtmlToText(html)
  const from = account?.emailAddress
    ? {
        name: account.displayName || app.user?.fullName || '',
        address: account.emailAddress,
      }
    : null
  const to = addresses(fields)
  return {
    head: { from, ...to, subject: fields.subject ?? '', snippet: snippetOf(text) },
    text: { text },
    body: {
      html,
      replyTo: [],
      messageId,
      ...thread,
      listUnsubscribe: null,
      listUnsubscribePost: false,
    },
  }
}

async function sealed(fields: Partial<DraftFields>, thread: Thread) {
  const { head, text, body } = await contents(fields, thread, null)
  const parts = await seal().parts(head, text, body)
  return { ...parts, from: fields.from ?? null }
}

const opened = async (reply: Promise<{ message: FullMessage }>) => {
  const { message } = await openReply(await reply)
  return message
}

export async function saveSealedDraft(id: number, fields: Partial<DraftFields>) {
  const body = await sealed(fields, await threadOf(id))
  return opened(api.put<{ message: FullMessage }>(`/api/mail/sealed-drafts/${id}`, body))
}

async function newDraft(fields: Partial<DraftFields>, thread: Thread) {
  const message = await opened(
    api.post<{ message: FullMessage }>('/api/mail/sealed-drafts', await sealed(fields, thread))
  )
  threads.set(message.id, thread)
  return message
}

export async function attachSealed(
  draftId: number,
  file: { filename: string; contentType: string; contentId: string | null },
  content: Uint8Array
): Promise<{ attachment: AttachmentInfo; file: SealedFile }> {
  if (content.length > MAX_BYTES) throw new Error('Files can be 25 MB at most.')
  const one = await seal().file(file, content)
  const form = new FormData()
  form.append('file', new Blob([one.content as Uint8Array<ArrayBuffer>]), 'file')
  form.append('seal', JSON.stringify(one.seal))
  form.append('meta', one.meta)
  const reply = await request<{ file: SealedFile }>(
    'POST',
    `/api/mail/sealed-drafts/${draftId}/files`,
    form
  )
  const { filename, contentType } = file
  const { id, size } = reply.file
  return { attachment: { id, filename, contentType, size, inline: false }, file: reply.file }
}

const MAX_BYTES = 25 * 1024 * 1024

/* --------------------------------- Starting -------------------------------- */

/** Who a new message is from: the mailbox the original came to, else the default one. */
function sender(original: OpenedParts | null): AccountSummary | null {
  const sending = accounts().filter((account) => account.canSend)
  return (
    byId(original?.mailAccountId) ??
    sending.find((account) => account.isDefault) ??
    sending[0] ??
    null
  )
}

export async function createSealedDraft(
  fields: Partial<DraftFields> & { replyTo?: number; mode?: ReplyMode }
) {
  const { replyTo, mode = 'reply', ...given } = fields
  const original = replyTo ? await openedParts(replyTo) : null
  const account = given.from === undefined ? sender(original) : (byId(given.from) ?? null)
  const start = original ? answering(original, mode) : { to: '', cc: '', subject: '', text: '' }
  const thread: Thread =
    original && mode !== 'forward'
      ? {
          inReplyTo: original.body.messageId,
          references:
            [original.body.references, original.body.messageId].filter(Boolean).join(' ') || null,
        }
      : { inReplyTo: null, references: null }
  const draft = await newDraft(
    {
      to: start.to,
      cc: start.cc,
      subject: start.subject,
      html: textToComposedHtml(withSignature(start.text, account?.signature)),
      ...given,
      from: account?.id ?? null,
    },
    thread
  )
  if (original && mode === 'forward') await copyFiles(original, draft.id)
  return draft
}

function answering(original: OpenedParts, mode: ReplyMode) {
  const { head, text, body, date } = original
  const source = { ...head, replyTo: body.replyTo, date, textBody: text.text }
  if (mode === 'forward') {
    return { to: '', cc: '', subject: forwardSubject(head.subject), text: forwarded(source) }
  }
  const own = accounts().flatMap((account) => account.emailAddress ?? [])
  const { to, cc } = replyRecipients(source, own, mode === 'replyAll')
  return {
    to: formatAddressList(to),
    cc: formatAddressList(cc),
    subject: replySubject(head.subject),
    text: quote(source),
  }
}

async function copyFiles(from: OpenedParts, draftId: number) {
  for (const file of from.files) {
    const { filename, contentType, contentId } = file
    await attachSealed(draftId, { filename, contentType, contentId }, await openedFileContent(file))
  }
}

/** A sent message (or any other) as a new draft, to change and send again. */
export async function editSealedAsNew(id: number) {
  const original = await openedParts(id)
  const { head, text, body } = original
  const written = original.folder === 'sent' && body.html
  const draft = await newDraft(
    {
      from: original.folder === 'sent' ? original.mailAccountId : (sender(null)?.id ?? null),
      to: formatAddressList(head.to),
      cc: formatAddressList(head.cc),
      bcc: formatAddressList(head.bcc),
      subject: head.subject,
      html: written ? body.html! : textToComposedHtml(text.text),
    },
    { inReplyTo: body.inReplyTo, references: body.references }
  )
  await copyFiles(original, draft.id)
  return draft
}

/* --------------------------------- Sending -------------------------------- */

const inBase64 = (bytes: Uint8Array) => {
  let binary = ''
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  }
  return btoa(binary)
}

const messageId = (from: string) =>
  `<${toB64(randomBytes(18))}@${from.split('@')[1] || 'chatter.invalid'}>`

/** For the engine: the message as it'll go out. */
async function outgoing(message: OpenedParts): Promise<OutgoingDraft> {
  const { head, text, body, files } = message
  const { composedHtmlForSending } = await import('@shared/mail/message_html')
  return {
    messageId: body.messageId!,
    from: head.from!,
    to: head.to,
    cc: head.cc,
    bcc: head.bcc,
    subject: head.subject,
    text: text.text,
    html: composedHtmlForSending(body.html ?? ''),
    inReplyTo: body.inReplyTo,
    references: body.references,
    files: await Promise.all(
      files.map(async (file) => ({
        filename: file.filename,
        contentType: file.contentType,
        contentId: file.contentId,
        content: inBase64(await openedFileContent(file)),
      }))
    ),
  }
}

/**
 * Sends a draft, in `delay` seconds or at `sendAt`: it waits on the server,
 * sealed, and one of this person's devices sends it (this one, if it's signed
 * in to the mailbox). Its Message-ID is made now, once, so whatever happens
 * from here on, it can be told whether it went.
 */
export async function sendDraft(
  id: number,
  fields: Partial<DraftFields>,
  when: { delay?: number; sendAt?: string } = {}
) {
  const account = byId(fields.from)
  if (!account?.emailAddress) throw new Error('Choose which mailbox it’s from.')
  const thread = await threadOf(id)
  const made = messageId(account.emailAddress)
  const { head, text, body } = await contents(fields, thread, made)
  if (![...head.to, ...head.cc, ...head.bcc].length) {
    throw new ApiError(422, { errors: [{ field: 'to', message: 'Add at least one recipient.' }] })
  }
  // Saved as a draft of that mailbox first: From may have changed since.
  await saveSealedDraft(id, fields)
  const parts = await seal().parts(head, text, body)
  const ids = seal().ids({ messageId: made, ...thread })
  await api.post(`/api/mail/sealed-drafts/${id}/schedule`, { ...parts, ...ids, ...when })
  threads.delete(id)
  // It waits now, whether or not this device can take it on right away.
  await holdWaiting().catch(() => undefined)
}

type WaitingMessage = {
  id: number
  salt: string
  account: number | null
  /** Milliseconds until it's due. */
  in: number
  state: 'waiting' | 'sending' | 'unsure'
}

/** Further off than this, it's handed over later: a device needn't have it in memory for weeks. */
const AHEAD_MS = 2 * 24 * 60 * 60_000

let holding: Promise<void> | null = null
let again = false

/**
 * Hands this device's engine everything that waits and it could send. Only the
 * page can open it, so whatever was written on another device gets here with
 * this (watch_mail.ts asks every minute).
 */
export function holdWaiting(): Promise<void> {
  if (holding) {
    again = true
    return holding
  }
  holding = (async () => {
    do {
      again = false
      await holdAll()
    } while (again)
  })().finally(() => (holding = null))
  return holding
}

async function holdAll() {
  if (mailLock.value !== 'ready' || !accounts().some(({ id }) => signedInHere(id))) return
  const { messages } = await api.get<{ messages: WaitingMessage[] }>('/api/mail/outbox')
  const mine = await heldHere()
  const held = new Map(mine.map((one) => [one.message, one.salt]))
  for (const [id, salt] of held) {
    if (!messages.some((one) => one.id === id && one.salt === salt)) await letGoHere(id)
  }
  for (const { id, salt, account, state, in: after } of messages) {
    if (state !== 'waiting' || after > AHEAD_MS || held.get(id) === salt) continue
    if (!account || !signedInHere(account)) continue
    try {
      const message = await openedParts(id)
      if (message.folder !== 'scheduled') continue
      const mailbox = { id, salt: message.salt, mailbox: account }
      await holdHere(mailbox, await outgoing(message), after, byId(account)?.sentFolder ?? null)
    } catch {
      // Changed just now, or Chatter wasn't reached: the next look sees.
    }
  }
}

/** Something Chatter writes itself: an answer to an invite, leaving a list. */
export async function sendWritten(
  from: number,
  message: { to: string; subject: string; text: string; inReplyTo: string | null },
  files: { filename: string; contentType: string; content: Uint8Array }[] = []
) {
  const { to, subject, text, inReplyTo } = message
  const fields = { from, to, cc: '', bcc: '', subject, html: textToComposedHtml(text) }
  const draft = await newDraft(fields, { inReplyTo, references: inReplyTo })
  for (const { content, ...file } of files) {
    await attachSealed(draft.id, { ...file, contentId: null }, content)
  }
  await sendDraft(draft.id, fields)
}
