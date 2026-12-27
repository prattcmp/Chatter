/**
 * The Email tab's side of a person's Private mail, on each of their devices:
 * lists, moving, flagging, snoozing, writing and sending, all on the device's
 * own copy (vault.ts). It does what the Chatter server's controllers do for
 * mail that the server keeps, with the same shared code under both.
 *
 * What changes here goes to the vault, and from there to the person's other
 * devices. Whichever of them next takes a turn at the mailbox (sync.ts) makes
 * the change at the provider.
 */
import { formatAddressList } from '../addresses.js'
import { type FileInfo } from '../files.js'
import type { FlagColor } from '../flags.js'
import type { Folder } from '../folders.js'
import * as filing from '../filing.js'
import type { RuleCondition, RuleSubject } from '../rules.js'
import { SEARCH_TEXT_LIMIT } from '../search_terms.js'
import type { MailVault } from '../vault/vault.js'
import { discard, newName } from './litter.js'
import { bodyOf, dropWake, fileOf } from './outbox.js'
import type { MailboxRecord, MessageRecord, RemovalRecord } from './records.js'
import { type ListOptions, type One, Shown } from './shown.js'
import { blobsOf } from './take_in.js'

/** What this device does for it. */
export type Around = {
  /** What the person is called, for a mailbox without a name of its own. */
  fullName(): string
  /** Their addresses in mailboxes that aren't here. */
  otherAddresses?(): string[]
  /** Pictures from elsewhere, as data: URLs. */
  remoteImages?(urls: string[]): Promise<Map<string, string>>
  /** Asks a local AI model about a message. Without it, rules that ask one can't be tried. */
  ask?(condition: Extract<RuleCondition, { field: 'ai' }>, subject: RuleSubject): Promise<boolean>
  /** A message waits to go from a mailbox: `at` (ms since 1970) is when. */
  waits?(message: { mailbox: string; at: number; wake?: string }): void
}

/** Something that can't be done, as the server would answer it. */
export class Refused extends Error {
  readonly status: number
  readonly body: { error?: string; errors?: { field: string; message: string }[] }
  constructor(status: number, what: string | { field: string; message: string }[]) {
    super(typeof what === 'string' ? what : what[0].message)
    this.status = status
    this.body = typeof what === 'string' ? { error: what } : { errors: what }
  }
}

export type BulkAction =
  'read' | 'unread' | 'star' | 'unstar' | 'move' | 'delete' | 'snooze' | 'label' | 'unlabel'
export type BulkOptions = {
  folder?: Folder
  customFolderId?: number
  until?: string
  flagColor?: FlagColor
  labelId?: number
}
export type Changes = {
  isRead?: boolean
  isStarred?: boolean
  flagColor?: FlagColor | null
  folder?: Folder
  customFolderId?: number
}

const YEARS = 5 * 366 * 24 * 60 * 60_000

/** A time in the future (ISO 8601), or null. */
export function future(value: string | undefined, now = Date.now()) {
  const at = Date.parse(value ?? '')
  return at > now - 30_000 && at < now + YEARS ? new Date(at).toISOString() : null
}

export class PrivateMail {
  readonly vault: MailVault
  readonly shown: Shown
  readonly around: Around
  private people: { name: string; address: string }[] | null = null

  constructor(vault: MailVault, around: Around) {
    this.vault = vault
    this.around = around
    this.shown = new Shown(vault, around.remoteImages ?? (async () => new Map()))
    vault.onChange(() => (this.people = null))
  }

  find(id: number): One {
    const name = this.vault.nameOf(id)
    const message = name?.startsWith('message/') ? this.vault.get<MessageRecord>(name) : null
    if (!name || !message) throw new Refused(404, 'That message is gone.')
    return [name, message]
  }

  /** Changes a message in place, and shows it as lists do. */
  private keep(name: string, message: MessageRecord) {
    this.vault.set(name, message)
    return this.shown.item([name, message])
  }

  /* --------------------------------- Reading -------------------------------- */

  folders = () => this.shown.counts()
  list = (options: ListOptions) => this.shown.list(options)

  /** Opening a message marks it read, unless it's the app that looks at it (`peek`). */
  async show(id: number, { images = false, peek = false } = {}) {
    const [name, message] = this.find(id)
    if (!message.isRead && !peek) this.vault.set(name, { ...message, isRead: true })
    return this.shown.whole(this.find(id), images ? 'always' : 'trusted')
  }

  /** People written to (they count for more) or heard from, for what's being typed. */
  contacts(typed: string) {
    this.people ??= this.everyone()
    const text = typed.trim().toLowerCase()
    if (!text) return []
    const found = this.people.filter(
      ({ name, address }) => address.includes(text) || name.toLowerCase().includes(text)
    )
    return found.slice(0, 8)
  }

  private everyone() {
    const all = new Map<string, { name: string; address: string; score: number; last: string }>()
    const count = (list: MessageRecord['to'], score: number, date: string) => {
      for (const { name, address } of list) {
        const key = address.toLowerCase()
        const one = all.get(key) ?? { name: '', address: key, score: 0, last: '' }
        one.score += score
        if (date >= one.last) Object.assign(one, { last: date, name: name || one.name })
        all.set(key, one)
      }
    }
    for (const [, { folder, from, to, cc, bcc, date }] of this.shown.messages()) {
      if (folder === 'sent') count([...to, ...cc, ...bcc], 3, date)
      else if (from && folder !== 'junk' && folder !== 'drafts') count([from], 1, date)
    }
    return [...all.values()]
      .sort((a, b) => b.score - a.score || (a.last < b.last ? 1 : -1))
      .map(({ name, address }) => ({ name, address }))
  }

  /* --------------------------------- Filing --------------------------------- */

  private customFolder(id: number | undefined) {
    for (const [, own] of this.vault.all<{ id: number }>('own-folder')) if (own.id === id) return id
    throw new Refused(422, 'Choose a folder.')
  }

  /**
   * Changes a message. One that waits to be sent only if no device has begun:
   * the vault says which was first.
   */
  private async change(name: string, message: MessageRecord, to: (m: MessageRecord) => void) {
    if (message.folder !== 'scheduled') {
      const next = { ...message }
      to(next)
      this.vault.set(name, next)
      return
    }
    const before = message.folder
    const changed = await this.vault.claim<MessageRecord>(name, (now) => {
      const next = { ...now }
      to(next)
      if (next.folder === before) return next
      if (now.sending?.claim && !now.sending.unsure) return null
      return { ...next, sending: null }
    })
    if (!changed) throw new Refused(409, 'It’s being sent now.')
    if (!this.vault.get<MessageRecord>(name)?.sending) dropWake(this.vault, message.sending)
  }

  async update(id: number, changes: Changes) {
    const [name, message] = this.find(id)
    const own = changes.folder === 'custom' ? this.customFolder(changes.customFolderId) : undefined
    const { isRead, isStarred, flagColor, folder } = changes
    await this.change(name, message, (m) => {
      if (isRead !== undefined) m.isRead = isRead
      if (isStarred !== undefined) filing.setFlag(m, isStarred)
      if (flagColor !== undefined) filing.setFlag(m, flagColor !== null, flagColor ?? undefined)
      if (folder && filing.isElsewhere(m, folder, own)) filing.moveTo(m, folder, own)
    })
    return this.shown.item(this.find(id))
  }

  setLabels(id: number, labelIds: number[]) {
    const [name, message] = this.find(id)
    const mine = new Set([...this.vault.all<{ id: number }>('label')].map(([, one]) => one.id))
    if (labelIds.some((one) => !mine.has(one))) throw new Refused(422, 'That label doesn’t exist.')
    return this.keep(name, { ...message, labelIds: [...new Set(labelIds)].sort((a, b) => a - b) })
  }

  /** Out of Trash, back to where it was. */
  restore(id: number) {
    const [name, message] = this.find(id)
    const next = { ...message }
    if (!filing.restoreFrom(next)) return this.shown.item([name, message])
    return this.keep(name, next)
  }

  /** To Trash; from Trash, gone for good. */
  async remove(id: number) {
    const [name, message] = this.find(id)
    if (message.folder === 'trash') {
      this.destroy([name, message])
      return { deleted: true }
    }
    await this.change(name, message, (m) => filing.moveTo(m, 'trash'))
    return { deleted: false }
  }

  private destroy([name, message]: One) {
    const { mailbox, at, there, messageId } = message
    if (at && there && mailbox && this.vault.get(mailbox)) {
      const { path, uid } = at
      const removal = { mailbox, messageId, path, uid, at: new Date().toISOString() }
      this.vault.set(newName('removal'), removal satisfies RemovalRecord)
    }
    this.vault.set(name, null)
    discard(this.vault, blobsOf(message))
  }

  emptyTrash() {
    const all = this.shown.matching({ folder: 'trash' })
    for (const one of all) this.destroy(one)
    return { deleted: all.length }
  }

  async bulk(ids: number[], action: BulkAction, options: BulkOptions = {}) {
    const { folder, flagColor, labelId } = options
    const own =
      action === 'move' && folder === 'custom'
        ? this.customFolder(options.customFolderId)
        : undefined
    if (action === 'label' || action === 'unlabel') {
      const known = [...this.vault.all<{ id: number }>('label')].some(
        ([, one]) => one.id === labelId
      )
      if (!known) throw new Refused(422, 'Choose a label.')
    }
    const until = action === 'snooze' ? future(options.until) : null
    if (action === 'snooze' && !until) throw new Refused(422, 'Pick a time in the future.')
    let deleted = 0
    let changed = 0
    for (const id of ids) {
      const name = this.vault.nameOf(id)
      const message = name && this.vault.get<MessageRecord>(name)
      if (!name || !message) continue
      changed++
      if (action === 'delete' && message.folder === 'trash') {
        this.destroy([name, message])
        deleted++
        continue
      }
      await this.change(name, message, (m) => {
        if (action === 'read' || action === 'unread') m.isRead = action === 'read'
        if (action === 'star') filing.setFlag(m, true, flagColor)
        if (action === 'unstar') filing.setFlag(m, false)
        if (action === 'delete') filing.moveTo(m, 'trash')
        if (until) filing.snoozeUntil(m, until)
        if (action === 'move' && folder && filing.isElsewhere(m, folder, own)) {
          filing.moveTo(m, folder, own)
        }
        if (action === 'unlabel') m.labelIds = m.labelIds.filter((one) => one !== labelId)
        if (action === 'label') {
          m.labelIds = [...new Set([...m.labelIds, labelId!])].sort((a, b) => a - b)
        }
      })
    }
    return { changed, deleted }
  }

  snooze(id: number, until: string) {
    const [name, message] = this.find(id)
    const at = future(until)
    if (!at) throw new Refused(422, 'Pick a time in the future.')
    const next = { ...message }
    if (!filing.snoozeUntil(next, at)) throw new Refused(422, 'Only received mail can be snoozed.')
    return this.keep(name, next)
  }

  /** Back to the Inbox now, as it is (read or not). */
  unsnooze(id: number) {
    const [name, message] = this.find(id)
    const next = { ...message }
    if (next.folder === 'snoozed') filing.moveTo(next, 'inbox')
    return this.keep(name, next)
  }

  /** Snoozed mail whose time has come, back in the Inbox. True: there was some. */
  wakeDue(now = Date.now()) {
    return wakeDue(this.vault, now)
  }

  /** A muted conversation leaves the Inbox, and its new replies go straight to Archive. */
  mute(id: number, muted: boolean) {
    const [name, message] = this.find(id)
    const { thread } = message
    const all: One[] = thread
      ? [...this.shown.messages()].filter(([, m]) => m.thread === thread)
      : [[name, message]]
    for (const [one, m] of all) {
      const next = { ...m }
      filing.mute(next, muted)
      this.vault.set(one, next)
    }
    return this.shown.item(this.find(id))
  }

  markAllRead(folder: Folder, account: number | null = null) {
    const unread = this.shown.matching({ folder, account, filter: 'unread' })
    for (const [name, message] of unread) this.vault.set(name, { ...message, isRead: true })
    return { changed: unread.length }
  }

  /** To Junk, by the rule that blocks its sender (made wherever rules are kept). */
  block(id: number, rule: number | null) {
    const [name, message] = this.find(id)
    if (['junk', 'drafts', 'sent', 'scheduled'].includes(message.folder)) {
      return this.shown.item([name, message])
    }
    const next = { ...message, filteredBy: rule ?? message.filteredBy }
    filing.moveTo(next, 'junk')
    return this.keep(name, next)
  }

  /* ---------------------------------- Files --------------------------------- */

  async attachment(id: number): Promise<FileInfo & { content: Uint8Array }> {
    const known = this.shown.file(id)
    if (!known) throw new Refused(404, 'That file is gone.')
    return { ...known.file, content: await fileOf(this.vault, known.file) }
  }

  /* ---------------------------------- Rules --------------------------------- */

  /** What rules look at in a message that's here. */
  async subjectOf(message: MessageRecord): Promise<RuleSubject> {
    const { text } = await bodyOf(this.vault, message)
    return {
      from: formatAddressList(message.from ? [message.from] : []),
      to: formatAddressList(message.to),
      cc: formatAddressList(message.cc),
      subject: message.subject,
      body: text,
      hasAttachments: message.files.length > 0,
      accountId: this.shown.accountOf(message),
    }
  }

  /* --------------------------------- Search --------------------------------- */

  /**
   * What changed since `cursor`, with its words, for the device's search index
   * (frontend/mail/lib/search_index.ts): the feed the server has for other mail.
   */
  async changes(cursor: string | null) {
    const { rows, more, seq } = this.vault.changedSince('message', Number(cursor ?? 0), 100)
    const messages = rows.flatMap((name) => {
      const message = this.vault.get<MessageRecord>(name)
      return message ? [[name, message] as One] : []
    })
    const names = messages.flatMap(([, { body }]) => (typeof body === 'string' ? [body] : []))
    await this.vault.getBlobs(names, { keep: true })
    return {
      messages: await Promise.all(
        messages.map(async (one) => ({
          ...this.shown.item(one),
          cc: one[1].cc,
          bcc: one[1].bcc,
          text: await bodyOf(this.vault, one[1]).then(
            ({ text }) => text.slice(0, SEARCH_TEXT_LIMIT),
            () => ''
          ),
        }))
      ),
      cursor: String(seq),
      more,
      ...this.totals(),
    }
  }

  private totals() {
    let count = 0
    let idSum = 0
    for (const id of this.ids()) {
      count++
      idSum = (idSum + (id % ID_SUM)) % ID_SUM
    }
    return { count, idSum }
  }

  ids() {
    return [...this.vault.all<MessageRecord>('message')].map(([name]) => this.vault.numberOf(name))
  }

  /** The person's own addresses, in every mailbox. */
  addresses() {
    const here = [...this.vault.all<MailboxRecord>('mailbox')].map(([, box]) => box.emailAddress)
    return [...here, ...(this.around.otherAddresses?.() ?? [])]
  }
}

/** Ids are added up modulo this, to compare a search index with what's here. */
export const ID_SUM = 2 ** 40

export function wakeDue(vault: MailVault, now = Date.now()) {
  let woken = false
  for (const [name, message] of [...vault.all<MessageRecord>('message')]) {
    if (message.folder !== 'snoozed' || !message.snoozedUntil) continue
    if (Date.parse(message.snoozedUntil) > now) continue
    const next = { ...message }
    filing.wakeUp(next)
    vault.set(name, next)
    woken = true
  }
  return woken
}
