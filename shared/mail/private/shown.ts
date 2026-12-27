/**
 * What the Email tab shows of a person's Private mail, in the shapes the
 * Chatter server gives it other mail in (app/services/mail/mailbox_view.ts and
 * message_presenter.ts there), so the tab needn't know the difference.
 */
import type { Address } from '../addresses.js'
import { FOLDERS, type Folder } from '../folders.js'
import { remoteImageUrls } from '../message_html.js'
import { type PresentedFile, presentMessage, shownInside } from '../present.js'
import { parseListUnsubscribe } from '../unsubscribe.js'
import type { MailVault } from '../vault/vault.js'
import { bodyOf, fileOf } from './outbox.js'
import type {
  BodyRecord,
  FileRecord,
  MailboxRecord,
  MessageRecord,
  RuleRecord,
  TrustedRecord,
} from './records.js'

export type Counts = { total: number; unread: number }
export type ListOptions = {
  folder: Folder | 'all'
  label?: number | null
  /** With "custom": which of the person's own folders. */
  customFolder?: number | null
  /** One mailbox's messages only. */
  account?: number | null
  /** With "inbox": every mailbox that notifies, in the unified Inbox or not. */
  notify?: boolean
  q?: string
  filter?: 'unread' | 'starred' | 'attachments' | null
  page?: number
}
export type One = [name: string, message: MessageRecord]

/** As many as the server's (config/email.ts). */
const PAGE_SIZE = 50
const MOST_IN_THREAD = 50

/** A mailbox that the Chatter server fetches, on a draft kept here until it's sent. */
export const onServer = (account: number) => `server/${account}`

const newestFirst = ([, a]: One, [, b]: One) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)

export class Shown {
  private files = new Map<number, { message: string; blob: string }>()

  constructor(
    private vault: MailVault,
    private remoteImages: (urls: string[]) => Promise<Map<string, string>>
  ) {}

  /** What the Email tab knows a mailbox by. Null: it was removed. */
  accountOf({ mailbox }: Pick<MessageRecord, 'mailbox'>) {
    if (!mailbox) return null
    if (mailbox.startsWith('server/')) return Number(mailbox.slice('server/'.length))
    return this.vault.get(mailbox) ? this.vault.numberOf(mailbox) : null
  }

  /** The other way round. */
  mailboxCalled(account: number | null | undefined) {
    if (!account) return null
    const name = this.vault.nameOf(account)
    return name?.startsWith('mailbox/') ? name : null
  }

  *messages(): Generator<One> {
    for (const one of this.vault.all<MessageRecord>('message')) {
      // An answer to an invite, on its way: nobody wrote it to see it.
      if (!one[1].quiet || one[1].sendError || one[1].sending?.unsure) yield one
    }
  }

  /* ---------------------------------- Lists --------------------------------- */

  /** The mailboxes with one of their switches off. */
  private without(which: 'inUnifiedInbox' | 'notify') {
    const out = new Set<string>()
    for (const [name, box] of this.vault.all<MailboxRecord>('mailbox')) {
      if (!box[which]) out.add(name)
    }
    return out
  }

  /** What a list has, in its order. */
  matching(options: ListOptions): One[] {
    const { folder, label, customFolder, account, notify, filter } = options
    const q = options.q?.trim().toLowerCase()
    const mailbox = account ? this.mailboxCalled(account) : null
    if (account && !mailbox) return []
    const leftOut =
      folder === 'inbox' && !account ? this.without(notify ? 'notify' : 'inUnifiedInbox') : null
    const found: One[] = []
    for (const one of this.messages()) {
      const [, m] = one
      if (folder === 'all' ? m.folder === 'trash' || m.folder === 'junk' : m.folder !== folder) {
        continue
      }
      if (mailbox && m.mailbox !== mailbox) continue
      if (leftOut && m.mailbox && leftOut.has(m.mailbox)) continue
      if (folder === 'custom' && m.customFolderId !== (customFolder ?? 0)) continue
      if (label && !m.labelIds.includes(label)) continue
      if (filter === 'unread' && m.isRead) continue
      if (filter === 'starred' && !m.isStarred) continue
      if (filter === 'attachments' && !m.files.length) continue
      if (q && !headHas(m, q)) continue
      found.push(one)
    }
    found.sort(newestFirst)
    // Waiting messages: the next to go (or come back) first.
    const next = (at: (m: MessageRecord) => string | null) => {
      found.sort(([, a], [, b]) => (at(a) ?? '').localeCompare(at(b) ?? ''))
    }
    if (folder === 'scheduled') next((m) => m.sending?.at ?? null)
    if (folder === 'snoozed') next((m) => m.snoozedUntil)
    return found
  }

  list(options: ListOptions) {
    const { page = 1 } = options
    const found = this.matching(options)
    return {
      messages: found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((one) => this.item(one)),
      page,
      hasMore: found.length > page * PAGE_SIZE,
      total: found.length,
    }
  }

  /** Unread counts: each folder's, and each mailbox's own Inbox. */
  counts() {
    const leftOut = this.without('inUnifiedInbox')
    const none = (): Counts => ({ total: 0, unread: 0 })
    const folders = Object.fromEntries(FOLDERS.map((f) => [f, none()])) as Record<string, Counts>
    const mailboxes: Record<number, Counts> = {}
    for (const [, message] of this.messages()) {
      const add = (counts: Counts) => {
        counts.total++
        if (!message.isRead) counts.unread++
      }
      const account = this.accountOf(message)
      if (message.folder === 'inbox' && account) {
        add((mailboxes[account] ??= none()))
        if (leftOut.has(message.mailbox!)) continue
      }
      add((folders[message.folder] ??= none()))
    }
    return { folders, mailboxes }
  }

  /** Of labels, or of folders of the person's own: how many messages, by id. */
  countsBy(ids: (message: MessageRecord) => number[]) {
    const counts = new Map<number, Counts>()
    for (const [, message] of this.messages()) {
      for (const id of ids(message)) {
        const count = counts.get(id) ?? { total: 0, unread: 0 }
        count.total++
        if (!message.isRead) count.unread++
        counts.set(id, count)
      }
    }
    return counts
  }

  /** A message as the list shows it. */
  item([name, message]: One) {
    const { sending } = message
    return {
      id: this.vault.numberOf(name),
      folder: message.folder,
      mailAccountId: this.accountOf(message),
      from: message.from,
      to: message.to,
      subject: message.subject,
      snippet: message.snippet,
      isRead: message.isRead,
      isStarred: message.isStarred,
      flagColor: message.isStarred ? (message.flagColor ?? ('red' as const)) : null,
      labelIds: message.labelIds,
      customFolderId: message.customFolderId,
      hasAttachments: message.files.length > 0,
      date: message.date,
      addedAt: message.addedAt,
      sendAt: sending?.at ?? null,
      sendError: message.sendError,
      ...(sending && {
        sending: sending.unsure
          ? ('unsure' as const)
          : sending.claim
            ? ('sending' as const)
            : ('waiting' as const),
      }),
      snoozedUntil: message.snoozedUntil,
      isMuted: message.isMuted,
    }
  }

  /* ------------------------------ Whole messages ----------------------------- */

  private fileId = ({ blob }: FileRecord) => this.vault.numberOf(`file/${blob}`)

  /** A file as the Email tab numbered it, and the message it's on. */
  file(id: number) {
    const known = this.files.get(id)
    const message = known && this.vault.get<MessageRecord>(known.message)
    const file = message && message.files.find(({ blob }) => blob === known.blob)
    return file ? { name: known.message, message, file } : null
  }

  noteFiles(name: string, files: FileRecord[]) {
    for (const file of files) this.files.set(this.fileId(file), { message: name, blob: file.blob })
  }

  /** A file as the app lists it. */
  listedFile(file: FileRecord) {
    const { filename, contentType, size, contentId } = file
    return { id: this.fileId(file), filename, contentType, size, inline: Boolean(contentId) }
  }

  isTrusted(address: string | undefined) {
    if (!address) return false
    const wanted = address.toLowerCase()
    for (const [, one] of this.vault.all<TrustedRecord>('trusted')) {
      if (one.address === wanted) return true
    }
    return false
  }

  /** Everything the reading pane, or the editor, shows. */
  async whole([name, message]: One, images: 'always' | 'trusted' | 'never') {
    const body = await bodyOf(this.vault, message)
    this.noteFiles(name, message.files)
    const inside = new Set(shownInside(message.files))
    const files: PresentedFile[] = await Promise.all(
      message.files.map(async (file) => ({
        ...file,
        id: this.fileId(file),
        content: inside.has(file) ? await fileOf(this.vault, file) : null,
      }))
    )
    const trusted = this.isTrusted(message.from?.address)
    const wanted = images === 'always' || (images === 'trusted' && trusted)
    const remoteImages =
      body.html && message.folder !== 'drafts' && wanted
        ? await this.remoteImages(remoteImageUrls(body.html))
        : undefined
    const { text, html, listUnsubscribe, ...rest } = body
    return {
      ...this.item([name, message]),
      ...presentMessage(
        {
          ...message,
          ...rest,
          textBody: text,
          htmlBody: html,
          ...waysToLeave(listUnsubscribe),
        },
        files,
        { remoteImages }
      ),
      senderTrusted: trusted,
      thread: this.thread(name, message),
      filteredBy: this.rule(message.filteredBy),
      account: this.account(message),
    }
  }

  /** The rest of its conversation, oldest first. */
  private thread(name: string, { thread }: MessageRecord) {
    if (!thread) return []
    return [...this.messages()]
      .filter(([one, m]) => m.thread === thread && one !== name && m.folder !== 'drafts')
      .sort((a, b) => newestFirst(b, a))
      .slice(0, MOST_IN_THREAD)
      .map((one) => this.item(one))
  }

  private rule(id: number | null) {
    if (!id) return null
    for (const [, rule] of this.vault.all<RuleRecord>('rule')) {
      if (rule.id === id) return { id, name: rule.name }
    }
    return null
  }

  private account(message: MessageRecord) {
    const box = message.mailbox && this.vault.get<MailboxRecord>(message.mailbox)
    return box ? { id: this.accountOf(message)!, label: box.emailAddress } : null
  }
}

/** What's typed, in what a list shows of a message. The rest of it is the search index's. */
function headHas({ subject, snippet, from, to }: MessageRecord, q: string) {
  const people = (list: (Address | null)[]) =>
    list.some((one) => one && `${one.name} ${one.address}`.toLowerCase().includes(q))
  return (
    subject.toLowerCase().includes(q) || snippet.toLowerCase().includes(q) || people([from, ...to])
  )
}

/**
 * Leaving a list with one click is a request that the server makes for other
 * mail. For Private mail it would hear which list: by email then, or on the
 * list's own page.
 */
function waysToLeave(
  listUnsubscribe: string | null
): Pick<BodyRecord, 'listUnsubscribe' | 'listUnsubscribePost'> {
  const { email, web } = parseListUnsubscribe(listUnsubscribe)
  const target = email ? listUnsubscribe : web ? `<${web}>` : null
  return { listUnsubscribe: target, listUnsubscribePost: false }
}
