/**
 * Writing mail on the device: drafts in the vault, their files, and handing
 * one over to be sent (outbox.ts). What DraftsController does on the Chatter
 * server for other mail.
 */
import { randomBytes, toB64, utf8 } from '../../e2ee/bytes.js'
import type { Address } from '../addresses.js'
import { type Original, withSignature } from '../compose.js'
import { textToComposedHtml } from '../compose_html.js'
import {
  type DraftFields,
  type DraftText,
  type FieldError,
  type ReplyMode,
  applyFields,
  senderFor,
  startFrom,
} from '../drafting.js'
import { type InviteAnswer, inviteReply } from '../ical.js'
import { sanitizeComposedHtml } from '../message_html.js'
import { inviteIn } from '../present.js'
import { inviteFile } from '../files.js'
import { threadKeyFor } from '../threads.js'
import { parseListUnsubscribe } from '../unsubscribe.js'
import { writeMessage } from '../device/write_message.js'
import type { MailVault } from '../vault/vault.js'
import { type PrivateMail, Refused, future } from './core.js'
import { discard, newName } from './litter.js'
import { bodyOf, dropWake, fileOf } from './outbox.js'
import type { BodyRecord, FileRecord, MailboxRecord, MessageRecord } from './records.js'
import { type One, onServer } from './shown.js'
import { MAX_FILE, blobsOf, bodyBlob, bodyFits, fileBlobs } from './take_in.js'

export type NewFile = {
  filename: string
  contentType: string
  contentId: string | null
  content: Uint8Array
}

/** A mailbox a draft can be from. */
export type Sender = {
  id: number
  emailAddress: string | null
  signature: string | null
  isDefault: boolean
  canSend: boolean
}

/** A message to answer or pass on, from wherever it's kept. */
export type Source = Original & {
  mailAccountId: number | null
  messageId: string | null
  references: string | null
  /** Those that go along when it's forwarded. */
  files(): Promise<NewFile[]>
}

/** A draft's text stays in its item up to this much, so typing doesn't make a blob each time. */
const SHORT = 40_000

/** Before that, a device is sure to be on: it was just written there. */
const LATER_MS = 2 * 60_000

const ANSWERED: Record<InviteAnswer, string> = {
  accepted: 'Accepted',
  tentative: 'Tentatively accepted',
  declined: 'Declined',
}

const EMPTY: DraftText = {
  to: [],
  cc: [],
  bcc: [],
  subject: '',
  textBody: '',
  htmlBody: null,
  snippet: '',
  inReplyTo: null,
  references: null,
}

export class Writing {
  private vault: MailVault
  private mail: PrivateMail
  /** `senders`: every mailbox the person can write from, those the server fetches too. */
  constructor(
    mail: PrivateMail,
    private senders: () => Sender[]
  ) {
    this.mail = mail
    this.vault = mail.vault
  }

  /* --------------------------------- Drafts --------------------------------- */

  private draft(id: number): One {
    const [name, message] = this.mail.find(id)
    if (message.folder !== 'drafts') throw new Refused(404, 'That draft is gone.')
    return [name, message]
  }

  private async textOf(message: MessageRecord): Promise<DraftText> {
    const { to, cc, bcc, subject, snippet } = message
    const { text, html, inReplyTo, references } = await bodyOf(this.vault, message)
    return { to, cc, bcc, subject, snippet, textBody: text, htmlBody: html, inReplyTo, references }
  }

  /** Puts a draft's text in its record. What's too long for that goes in a blob first. */
  private async fill(message: MessageRecord, draft: DraftText): Promise<MessageRecord> {
    const { to, cc, bcc, subject, snippet, textBody, htmlBody, inReplyTo, references } = draft
    const body: BodyRecord = {
      ...{ text: textBody, html: htmlBody, replyTo: [], inReplyTo, references },
      ...{ listUnsubscribe: null, listUnsubscribePost: false },
    }
    if (!bodyFits(body)) {
      throw new Refused(413, 'This message is too long. Attach part of it as a file.')
    }
    const next = { ...message, to, cc, bcc, subject, snippet, body: body as string | BodyRecord }
    if (utf8(JSON.stringify(next)).length > SHORT) {
      const name = `${newName('blob')}/body`
      await this.vault.putBlobs([bodyBlob(name, body)])
      next.body = name
    }
    if (typeof message.body === 'string') discard(this.vault, [message.body])
    return next
  }

  private mailboxOf(from: number | null, errors: FieldError[]) {
    if (from === null) return null
    const name = this.mail.shown.mailboxCalled(from)
    if (name) return name
    if (this.senders().some(({ id }) => id === from)) return onServer(from)
    errors.push({ field: 'from', message: 'Choose who it’s from.' })
    return null
  }

  private blank(mailbox: string | null): MessageRecord {
    const now = new Date().toISOString()
    return {
      ...{ mailbox, source: 'composed', messageId: null, thread: null, from: null },
      ...{ to: [], cc: [], bcc: [], subject: '', snippet: '', date: now, addedAt: now },
      ...{ folder: 'drafts', previousFolder: null, customFolderId: null, snoozedUntil: null },
      ...{ isRead: true, isStarred: false, flagColor: null, isMuted: false },
      ...{ files: [], size: 0, labelIds: [], filteredBy: null, rulesWaiting: null },
      ...{ inviteResponse: null, sending: null, sendError: null, at: null, there: null },
      body: {
        ...{ text: '', html: null, replyTo: [], inReplyTo: null, references: null },
        ...{ listUnsubscribe: null, listUnsubscribePost: false },
      },
    }
  }

  private whole = (name: string) =>
    this.mail.shown.whole([name, this.vault.get<MessageRecord>(name)!], 'never')

  /** A new draft: empty, as given, or an answer to `source`. */
  async create(
    fields: DraftFields & { from?: number | null; mode?: ReplyMode } = {},
    source: Source | null = null
  ) {
    const { from, mode = 'reply', ...input } = fields
    const draft: DraftText = { ...EMPTY }
    if (source) startFrom(draft, source, mode, this.mail.addresses())
    const senders = this.senders()
    const sender =
      from === undefined
        ? senderFor(senders, source?.mailAccountId)
        : (senders.find(({ id }) => id === from) ?? null)
    if (input.body === undefined) {
      draft.textBody = withSignature(draft.textBody, sender?.signature)
    }
    const errors = applyFields(draft, input)
    if (input.html === undefined && input.body === undefined) {
      draft.htmlBody = textToComposedHtml(draft.textBody)
    }
    const mailbox = this.mailboxOf(sender?.id ?? null, errors)
    if (errors.length) throw new Refused(422, errors)
    const files = source && mode === 'forward' ? await this.store(await source.files()) : []
    return this.add({ ...(await this.fill(this.blank(mailbox), draft)), files })
  }

  private async add(message: MessageRecord) {
    const name = newName('message/new')
    this.vault.set(name, message)
    return this.whole(name)
  }

  async save(id: number, fields: DraftFields & { from?: number | null }) {
    const [name, message] = this.draft(id)
    const next = await this.applied(message, fields)
    this.vault.set(name, { ...this.latest(name), ...next, date: new Date().toISOString() })
    return this.whole(name)
  }

  /** What may have changed while its text was put away: a file was added. */
  private latest(name: string) {
    return this.vault.get<MessageRecord>(name) ?? undefined
  }

  /** The form, on top of the draft: only the fields it has. */
  private async applied(message: MessageRecord, fields: DraftFields & { from?: number | null }) {
    const { from, ...input } = fields
    const draft = await this.textOf(message)
    const errors = applyFields(draft, input)
    const mailbox = from === undefined ? message.mailbox : this.mailboxOf(from, errors)
    if (errors.length) throw new Refused(422, errors)
    const { files, ...filled } = await this.fill(message, draft)
    // Its files are its record's own business (`attach`).
    void files
    return { ...filled, mailbox }
  }

  /** A sent message (or any other) as a new draft, to change and send again. */
  async editAsNew(id: number) {
    const [, original] = this.mail.find(id)
    const text = await this.textOf(original)
    const { mailbox, folder, source } = original
    text.htmlBody =
      source === 'composed' && text.htmlBody
        ? sanitizeComposedHtml(text.htmlBody)
        : textToComposedHtml(text.textBody)
    const from = folder === 'sent' ? mailbox : this.defaultMailbox()
    const files = await this.store(await this.filesOf(original))
    return this.add({ ...(await this.fill(this.blank(from), text)), files })
  }

  private defaultMailbox() {
    const sender = senderFor(this.senders(), null)
    return this.mailboxOf(sender?.id ?? null, [])
  }

  /** A draft that was kept elsewhere until now, or the other way round: all of it. */
  async parts(id: number) {
    const [, message] = this.draft(id)
    const { inReplyTo, references } = await this.textOf(message)
    return { inReplyTo, references, files: await this.filesOf(message) }
  }

  async takeOver(
    fields: DraftFields & { from?: number | null },
    parts: { inReplyTo: string | null; references: string | null; files: NewFile[] }
  ) {
    const errors: FieldError[] = []
    const { from, ...input } = fields
    const { inReplyTo, references } = parts
    const draft = { ...EMPTY, inReplyTo, references }
    errors.push(...applyFields(draft, input))
    const mailbox = this.mailboxOf(from ?? null, errors)
    if (errors.length) throw new Refused(422, errors)
    const files = await this.store(parts.files)
    return this.add({ ...(await this.fill(this.blank(mailbox), draft)), files })
  }

  /** Gone at once: it's kept elsewhere now. */
  drop(id: number) {
    const [name, message] = this.draft(id)
    this.vault.set(name, null)
    discard(this.vault, blobsOf(message))
  }

  /* ---------------------------------- Files --------------------------------- */

  /** A message's files, with what's in them. */
  filesOf(message: MessageRecord): Promise<NewFile[]> {
    return Promise.all(
      message.files.map(async (file) => {
        const { filename, contentType, contentId } = file
        return { filename, contentType, contentId, content: await fileOf(this.vault, file) }
      })
    )
  }

  private async store(files: NewFile[]): Promise<FileRecord[]> {
    const records: FileRecord[] = []
    for (const file of files) {
      const { record, blobs } = fileBlobs(newName('blob'), file)
      await this.vault.putBlobs(blobs)
      records.push(record)
    }
    return records
  }

  async attach(id: number, file: NewFile) {
    const [name] = this.draft(id)
    if (file.content.length > MAX_FILE) {
      throw new Refused(422, [{ field: 'file', message: 'Files can be 25 MB at most.' }])
    }
    const [record] = await this.store([{ ...file, filename: file.filename.slice(0, 255) }])
    const [, message] = this.draft(id)
    const files = [...message.files, record]
    this.vault.set(name, { ...message, files })
    this.mail.shown.noteFiles(name, files)
    return this.mail.shown.listedFile(record)
  }

  detach(fileId: number) {
    const known = this.mail.shown.file(fileId)
    if (!known) return { deleted: true }
    const { name, message, file } = known
    if (message.folder !== 'drafts') {
      throw new Refused(409, 'Only files on a draft can be removed.')
    }
    this.vault.set(name, { ...message, files: message.files.filter((one) => one !== file) })
    discard(this.vault, blobsOf({ body: '', files: [file] }).slice(1))
    return { deleted: true }
  }

  /** A message to answer, for `create`. */
  async source(id: number): Promise<Source> {
    const [, message] = this.mail.find(id)
    const { subject, from, to, cc, date, messageId } = message
    const { text, replyTo, references } = await bodyOf(this.vault, message)
    return {
      ...{ subject, from, to, cc, date, messageId, replyTo, references, textBody: text },
      mailAccountId: this.mail.shown.accountOf(message),
      files: () => this.filesOf(message),
    }
  }

  /* --------------------------------- Sending -------------------------------- */

  /**
   * Hands a draft over to be sent: now, in `delay` seconds (to undo it), or
   * at `sendAt`. It waits in Scheduled, in the vault, and one of the person's
   * devices sends it. Its Message-ID is made now, once, so whatever happens
   * from here on, it can be told whether it went.
   */
  async send(
    id: number,
    fields: DraftFields & { from?: number | null },
    when: { delay?: number; sendAt?: string } = {}
  ) {
    const [name, message] = this.draft(id)
    const next = { ...(await this.applied(message, fields)) }
    const at = when.sendAt
      ? future(when.sendAt)
      : new Date(Date.now() + (when.delay ?? 0) * 1000).toISOString()
    if (!at) throw new Refused(422, [{ field: 'sendAt', message: 'Pick a time in the future.' }])
    // Whatever's wrong from here on, what was written is saved.
    this.vault.set(name, { ...this.latest(name), ...next })
    if (![...next.to, ...next.cc, ...next.bcc].length) {
      throw new Refused(422, [{ field: 'to', message: 'Add at least one recipient.' }])
    }
    await this.schedule(name, at)
    return { message: await this.whole(name), scheduled: true }
  }

  private async schedule(name: string, at: string) {
    const message = this.vault.get<MessageRecord>(name)!
    const box = message.mailbox && this.vault.get<MailboxRecord>(message.mailbox)
    if (!box) throw new Refused(422, 'Choose a mail account to send it from.')
    const { inReplyTo, references } = await bodyOf(this.vault, message)
    // Later: the server is asked to wake the person's phones then.
    const wake = Date.parse(at) > Date.now() + LATER_MS ? toB64(randomBytes(32)) : undefined
    const messageId = `<${toB64(randomBytes(18))}@${box.emailAddress.split('@')[1] || 'chatter.invalid'}>`
    this.vault.set(name, {
      ...message,
      folder: 'scheduled',
      from: { name: box.displayName || this.mail.around.fullName(), address: box.emailAddress },
      messageId,
      thread: threadKeyFor(messageId, inReplyTo, references),
      isRead: true,
      sending: { at, claim: null, unsure: false, ...(wake && { wake }) },
      sendError: null,
    } satisfies MessageRecord)
    // Nothing is sent until every device could know of it. Offline, it waits here.
    await this.vault.save()
    await this.vault.flush().catch(() => undefined)
    this.mail.around.waits?.({ mailbox: message.mailbox!, at: Date.parse(at), wake })
  }

  /** Undo send, or don't send later after all: back to Drafts, unless a device has begun. */
  async cancel(id: number) {
    const [name, message] = this.mail.find(id)
    if (message.folder === 'drafts') return this.whole(name)
    const back = await this.vault.claim<MessageRecord>(name, (now) =>
      now.folder === 'scheduled' && now.sending && !now.sending.claim
        ? { ...now, folder: 'drafts', sending: null }
        : null
    )
    if (back) {
      dropWake(this.vault, message.sending)
      return this.whole(name)
    }
    const now = this.vault.get<MessageRecord>(name)
    throw new Refused(
      409,
      now?.folder === 'sent' ? 'It has already been sent.' : 'It’s being sent now.'
    )
  }

  /** Nobody could tell whether it went, and its owner has looked. */
  async settle(id: number, went: boolean) {
    const [name] = this.mail.find(id)
    const now = new Date().toISOString()
    const settled = await this.vault.claim<MessageRecord>(name, (message) => {
      if (!message.sending?.unsure) return null
      return went
        ? { ...message, folder: 'sent', sending: null, sendError: null }
        : { ...message, sending: { at: now, claim: null, unsure: false } }
    })
    if (!settled) throw new Refused(409, 'That has been settled already.')
    const { mailbox } = this.vault.get<MessageRecord>(name)!
    if (!went) this.mail.around.waits?.({ mailbox: mailbox!, at: Date.now() })
  }

  /** Something Chatter writes itself. Nothing of it stays once it went. */
  private async sendQuietly(
    mailbox: string,
    text: { to: Address[]; subject: string; text: string; inReplyTo: string | null },
    files: NewFile[] = []
  ) {
    const draft: DraftText = {
      ...{ ...EMPTY, to: text.to, subject: text.subject, textBody: text.text },
      ...{ htmlBody: textToComposedHtml(text.text), inReplyTo: text.inReplyTo },
      references: text.inReplyTo,
    }
    const message = await this.fill(this.blank(mailbox), draft)
    const name = newName('message/new')
    this.vault.set(name, { ...message, files: await this.store(files), quiet: true })
    await this.schedule(name, new Date().toISOString())
  }

  private sendingMailbox({ mailbox }: MessageRecord) {
    if (mailbox && this.vault.get(mailbox)) return mailbox
    throw new Refused(502, 'Couldn’t send it: the mailbox it came to isn’t in Chatter any more.')
  }

  /** Yes, maybe or no: a reply the organizer's calendar understands. */
  async rsvp(id: number, answer: InviteAnswer) {
    const [name, message] = this.mail.find(id)
    const file = inviteFile(message.files)
    const content = file && (await fileOf(this.vault, file))
    const invite = inviteIn(message.folder, content ? [{ ...file, id: 0, content }] : [], null)
    if (!invite || invite.method !== 'REQUEST' || !invite.organizer) {
      throw new Refused(422, 'This message has no invite to answer.')
    }
    const mailbox = this.sendingMailbox(message)
    const box = this.vault.get<MailboxRecord>(mailbox)!
    const mine = new Set(this.mail.addresses().map((address) => address.toLowerCase()))
    const attendee = invite.attendees.find((one) => mine.has(one.address)) ?? {
      name: box.displayName || this.mail.around.fullName(),
      address: box.emailAddress.toLowerCase(),
    }
    const verb = ANSWERED[answer]
    await this.sendQuietly(
      mailbox,
      {
        to: [{ name: invite.organizer.name, address: invite.organizer.address }],
        subject: `${verb}: ${invite.summary || message.subject}`,
        text: `${attendee.name || attendee.address} ${verb.toLowerCase()} this invitation.`,
        inReplyTo: message.messageId,
      },
      [
        {
          filename: 'invite.ics',
          contentType: 'text/calendar; charset=utf-8; method=REPLY',
          contentId: null,
          content: utf8(inviteReply(invite, attendee, answer)),
        },
      ]
    )
    this.vault.set(name, { ...this.vault.get<MessageRecord>(name)!, inviteResponse: answer })
    return { response: answer }
  }

  /** Leaves a mailing list, by mail. (The app opens a list's page itself.) */
  async unsubscribe(id: number) {
    const [, message] = this.mail.find(id)
    const { listUnsubscribe } = await bodyOf(this.vault, message)
    const { email } = parseListUnsubscribe(listUnsubscribe)
    if (!email) throw new Refused(422, 'This message has no way to unsubscribe by mail.')
    await this.sendQuietly(this.sendingMailbox(message), {
      to: [{ name: '', address: email.address }],
      subject: email.subject,
      text: email.body || 'unsubscribe',
      inReplyTo: null,
    })
    return { method: 'email' as const, done: true, to: email.address }
  }

  /** A message as a file that other mail apps open, made from its parts. */
  async eml(id: number) {
    const [, message] = this.mail.find(id)
    const { from, to, cc, bcc, subject, messageId, date, folder } = message
    const { text, html, replyTo, inReplyTo, references } = await bodyOf(this.vault, message)
    // Bcc is only known (and only kept) for mail the person wrote.
    const own = ['sent', 'drafts', 'scheduled'].includes(folder)
    return writeMessage(
      {
        ...{ to, cc, subject, text, replyTo, inReplyTo, references },
        ...(own && { bcc }),
        from: from ?? { name: '', address: '' },
        html: html ?? textToComposedHtml(text),
        messageId: messageId ?? '',
        date: new Date(date),
        files: await this.filesOf(message),
      },
      () => toB64(randomBytes(18))
    )
  }
}
