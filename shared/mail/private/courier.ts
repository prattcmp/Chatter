/**
 * Between a mailbox at its provider and the person's vault, on whichever of
 * their devices is fetching it: files what comes in, finds what was changed in
 * Chatter and has yet to be changed there, and remembers how far each folder is.
 * What MailSyncService and ImapWriter do with the server's database, for
 * mailboxes the server knows nothing of.
 *
 * Two devices may be at it at once. Each message has a name that both make the
 * same way, so what both bring in is one message, not two (records.ts puts the
 * rest together).
 */
import { applyActions, isElsewhere, moveTo } from '../filing.js'
import type { ReadMessage } from '../device/read_message.js'
import type { ListedFolder } from '../device/imap.js'
import { BACKFILL_ORDER, FLAG_WINDOW, customFolders, mapFolders } from '../server_folders.js'
import type { Folder } from '../folders.js'
import type { MoveTo } from '../device/provider_api.js'
import type { MailVault } from '../vault/vault.js'
import { discard, sweep } from './litter.js'
import type {
  FolderRecord,
  MailboxRecord,
  Marks,
  MessageRecord,
  OwnFolderRecord,
  RemovalRecord,
  RuleRecord,
} from './records.js'
import { type Blob, blobsOf, matchingRules, noteOn, subjectOf, takeApart } from './take_in.js'

/** A folder at the provider, as a sync goes through it. `held`: messages kept from it. */
export type FolderState = FolderRecord & { name: string; held: number }

export type Known = Marks & { name: string; uid: number }

/** A change made in Chatter, to make at the provider too. */
export type Change =
  | ({
      kind: 'update'
      name: string
      path: string
      uid: number
      /** Where it was moved to. `create`: the provider has no such folder yet. */
      moveTo: { path: string; create: boolean } | null
    } & Marks)
  | { kind: 'delete'; name: string; path: string; uid: number }

/** What came in is given to the vault once there's this much of it, or this long after the last time. */
const BATCH_BYTES = 4 * 1024 * 1024
const BATCH_MESSAGES = 25
const BATCH_MS = 4000

/** How long a message deleted here is looked for at its provider. */
const REMOVAL_MS = 30 * 24 * 60 * 60_000

/** Folders of Chatter's own: a message in one stays where it is at the provider. */
const ONLY_HERE = new Set<Folder>(['snoozed', 'drafts', 'scheduled'])

const marksOf = ({ isRead, isStarred, flagColor }: Marks): Marks => ({
  isRead,
  isStarred,
  flagColor: isStarred ? (flagColor ?? 'red') : null,
})
const sameMarks = (a: Marks, b: Marks) =>
  a.isRead === b.isRead && a.isStarred === b.isStarred && a.flagColor === b.flagColor

/** `mailbox`: "mailbox/<key>". */
export const folderName = (mailbox: string, path: string) =>
  `folder/${mailbox.slice('mailbox/'.length)}/${path}`

/** What a message fetched from a provider is called. */
function messageName(
  mailbox: string,
  message: { id: string | null; place: string; sent: boolean }
) {
  const { id, place, sent } = message
  const key = mailbox.slice('mailbox/'.length)
  return `message/${key}/${sent ? 'sent' : 'mail'}/${id ?? `at/${place}`}`
}

/** One of the person's own folders, by its name. It's made if there's none. */
export function ownFolderCalled(vault: MailVault, wanted: string) {
  const called = wanted.slice(0, 200)
  for (const [, folder] of vault.all<OwnFolderRecord>('own-folder')) {
    if (folder.name.toLowerCase() === called.toLowerCase()) return folder
  }
  // Two devices that find it at the same moment make the same one.
  let name = `own-folder/${called.toLowerCase()}`
  while (vault.get(name)) name += '+'
  const folder: OwnFolderRecord = { id: vault.numberOf(name), name: called }
  vault.set(name, folder)
  return folder
}

export const rulesInOrder = (vault: MailVault) =>
  [...vault.all<RuleRecord>('rule')]
    .map(([, rule]) => rule)
    .sort((a, b) => a.position - b.position || a.id - b.id)

/** The person's own labels and folders, for what a rule does. */
export function ownThings(vault: MailVault) {
  const ids = (kind: string) =>
    new Set([...vault.all<{ id: number }>(kind)].map(([, { id }]) => id))
  const [labels, folders] = [ids('label'), ids('own-folder')]
  return { label: (id: number) => labels.has(id), folder: (id: number) => folders.has(id) }
}

/** Does what rules say to a message, in order, until it has left the Inbox. */
export function followRules(vault: MailVault, rules: RuleRecord[], message: MessageRecord) {
  const mine = ownThings(vault)
  let moved = false
  let changed = false
  for (const rule of rules) {
    if (message.folder !== 'inbox') break
    const did = applyActions(rule.actions, message, mine)
    if (!did.changed) continue
    message.labelIds = [...new Set([...message.labelIds, ...did.labels])].sort((a, b) => a - b)
    message.filteredBy ??= rule.id
    moved ||= did.moved
    changed = true
  }
  return { moved, changed }
}

export class Courier {
  readonly mailbox: MailboxRecord
  private vault: MailVault
  private name: string
  /** This mailbox's messages, and all that share a Message-ID. */
  private byPlace = new Map<string, string>()
  private byMessageId = new Map<string, Set<string>>()
  private muted = new Set<string>()
  private folderStates = new Map<string, FolderState>()
  private blobs: Blob[] = []
  private found: [name: string, record: MessageRecord][] = []
  private bytes = 0
  private since = Date.now()
  /** Deleted here for good, and not yet at the provider. */
  private removed = new Map<string, string>()

  /** `name`: the mailbox's. Its record is in the vault. */
  constructor(vault: MailVault, name: string) {
    const mailbox = vault.get<MailboxRecord>(name)
    if (!mailbox) throw new Error('That mailbox is gone.')
    this.vault = vault
    this.name = name
    this.mailbox = mailbox
    for (const [one, message] of vault.all<MessageRecord>('message')) this.index(one, message)
    const old = Date.now() - REMOVAL_MS
    for (const [one, removal] of [...vault.all<RemovalRecord>('removal')]) {
      if (removal.mailbox !== name || removal.uid !== null) continue
      // It never turned up: its provider deleted it too by now.
      if (Date.parse(removal.at) < old) vault.set(one, null)
      else if (removal.messageId) this.removed.set(removal.messageId, one)
    }
  }

  private place = (path: string, uid: number) => `${uid} ${path}`

  private index(name: string, message: MessageRecord) {
    if (message.mailbox === this.name && message.at?.uid) {
      this.byPlace.set(this.place(message.at.path, message.at.uid), name)
    }
    if (message.messageId) {
      if (!this.byMessageId.has(message.messageId))
        this.byMessageId.set(message.messageId, new Set())
      this.byMessageId.get(message.messageId)!.add(name)
    }
    if (message.isMuted && message.thread) this.muted.add(message.thread)
  }

  private get(name: string) {
    return (
      this.found.find(([one]) => one === name)?.[1] ?? this.vault.get<MessageRecord>(name) ?? null
    )
  }

  private *messages(): Generator<[string, MessageRecord]> {
    for (const [name, message] of this.vault.all<MessageRecord>('message')) {
      if (message.mailbox === this.name) yield [name, message]
    }
  }

  private *with(messageId: string | null): Generator<[string, MessageRecord]> {
    for (const name of (messageId && this.byMessageId.get(messageId)) || []) {
      const message = this.get(name)
      if (message) yield [name, message]
    }
  }

  /* --------------------------------- Folders -------------------------------- */

  /** The mailbox's folders, as the provider lists them now, and how far each one is. */
  folders(listed: ListedFolder[]): FolderState[] {
    const held = new Map<string, number>()
    for (const [, { at }] of this.messages())
      if (at) held.set(at.path, (held.get(at.path) ?? 0) + 1)
    const mapped = mapFolders(listed)
    const all: [path: string, folder: Folder, own: number | null][] = [...mapped].map(
      ([folder, path]) => [path, folder, null]
    )
    for (const { path } of customFolders(listed, new Set(mapped.values()))) {
      const before = this.vault.get<FolderRecord>(folderName(this.name, path))
      if (before?.ignored) continue
      const own = before?.customFolderId ?? ownFolderCalled(this.vault, path).id
      all.push([path, 'custom', own])
    }
    return all
      .map(([path, folder, customFolderId]) => {
        const name = folderName(this.name, path)
        const record: FolderRecord = {
          uidValidity: null,
          lastUid: null,
          oldestUid: null,
          backfilled: false,
          ignored: false,
          ...this.vault.get<FolderRecord>(name),
          mailbox: this.name,
          path,
          folder,
          customFolderId,
        }
        const state = { ...record, name, held: held.get(path) ?? 0 }
        this.folderStates.set(name, state)
        return state
      })
      .sort((a, b) => BACKFILL_ORDER.indexOf(a.folder) - BACKFILL_ORDER.indexOf(b.folder))
  }

  /** The provider numbered a folder anew: where its messages are isn't known any more. */
  renumbered(folder: FolderState) {
    for (const [name, message] of this.messages()) {
      if (message.at?.path !== folder.path || message.at.uid === null) continue
      this.byPlace.delete(this.place(folder.path, message.at.uid))
      this.vault.set(name, { ...message, at: { path: folder.path, uid: null } })
    }
  }

  /* --------------------------------- Changes -------------------------------- */

  /** What was changed in Chatter and isn't at the provider yet. */
  changes(): Change[] {
    const changes: Change[] = []
    for (const [name, removal] of this.vault.all<RemovalRecord>('removal')) {
      if (removal.mailbox === this.name && removal.uid !== null) {
        changes.push({ kind: 'delete', name, path: removal.path, uid: removal.uid })
      }
    }
    for (const [name, message] of this.messages()) {
      const change = this.changeTo(name, message)
      if (change) changes.push(change)
    }
    return changes
  }

  /** One that's still to be found at the provider (`at.uid`) waits for that. */
  private changeTo(name: string, message: MessageRecord): Change | null {
    const { at, there } = message
    if (!at?.uid || !there) return null
    const marks = marksOf(message)
    const goes = this.moved(message) ? this.pathFor(message) : null
    const to = goes && goes.path !== at.path ? goes : null
    if (!to && sameMarks(marks, there)) return null
    return { kind: 'update', name, path: at.path, uid: at.uid, moveTo: to, ...marks }
  }

  private moved({ folder, customFolderId, there }: MessageRecord) {
    if (!there || ONLY_HERE.has(folder)) return false
    return there.folder !== folder || there.customFolderId !== customFolderId
  }

  /**
   * What was changed, for a provider's own service: it knows no paths and
   * UIDs, but messages by their Message-ID.
   */
  serviceChanges() {
    const changes: (Marks & { name: string; messageId: string; movedTo: MoveTo | null })[] = []
    for (const [name, message] of this.messages()) {
      const { messageId, there, folder, customFolderId } = message
      if (!messageId || !there || !message.at) continue
      const moved = this.moved(message)
      const marks = marksOf(message)
      if (!moved && sameMarks(marks, there)) continue
      const movedTo = moved ? { folder, name: this.ownFolder(customFolderId)?.name ?? null } : null
      changes.push({ name, messageId, movedTo, ...marks })
    }
    return changes
  }

  private ownFolder(id: number | null) {
    if (id === null) return null
    for (const [, own] of this.vault.all<OwnFolderRecord>('own-folder'))
      if (own.id === id) return own
    return null
  }

  /** Where a message goes at the provider. Null: nowhere there, so it stays where it is. */
  private pathFor({ folder, customFolderId }: MessageRecord) {
    for (const [, one] of this.vault.all<FolderRecord>('folder')) {
      if (one.mailbox !== this.name || one.ignored || one.folder !== folder) continue
      if (folder !== 'custom' || one.customFolderId === customFolderId) {
        return { path: one.path, create: false }
      }
    }
    const own = folder === 'custom' ? this.ownFolder(customFolderId) : null
    return own && { path: own.name, create: true }
  }

  /**
   * A change was made there. `to`: where the message is now, if it was moved
   * (without a path or a UID where they aren't known: the next sync finds it).
   */
  async done(
    change: { kind: 'delete'; name: string } | ({ kind: 'update'; name: string } & Marks),
    to: { path: string; uid: number | null; made?: boolean } | null
  ) {
    if (change.kind === 'delete') this.vault.set(change.name, null)
    else {
      const message = this.vault.get<MessageRecord>(change.name)
      if (!message) return
      const { isRead, isStarred, flagColor } = change
      const { folder, customFolderId } = message
      if (to?.made && customFolderId) {
        const name = folderName(this.name, to.path)
        this.vault.set(name, {
          ...{ uidValidity: null, lastUid: null, oldestUid: null, backfilled: false },
          ...this.vault.get<FolderRecord>(name),
          ...{
            mailbox: this.name,
            path: to.path,
            folder: 'custom',
            customFolderId,
            ignored: false,
          },
        } satisfies FolderRecord)
      }
      const at = to ? { path: to.path, uid: to.uid } : message.at
      this.vault.set(change.name, {
        ...message,
        at,
        there: {
          ...{ isRead, isStarred, flagColor },
          ...(to ? { folder, customFolderId } : place(message.there!)),
        },
      } satisfies MessageRecord)
      if (at?.uid) this.byPlace.set(this.place(at.path, at.uid), change.name)
    }
    // At once: until the others know, a message that was moved looks deleted to them.
    await this.vault.flush()
  }

  /* -------------------------------- What's there ------------------------------ */

  /** The newest messages kept from a folder, to compare with what's there now. */
  known(folder: FolderState): Known[] {
    const known: Known[] = []
    for (const [name, message] of this.messages()) {
      const { at, there } = message
      if (at?.path !== folder.path || !at.uid || !there) continue
      // What was changed here counts until the provider has heard of it.
      if (this.changeTo(name, message)) continue
      known.push({ name, uid: at.uid, ...marksOf(message) })
    }
    return known.sort((a, b) => b.uid - a.uid).slice(0, FLAG_WINDOW)
  }

  /** What another mail app marked. */
  marked(changed: (Marks & { name: string })[]) {
    for (const { name, isRead, isStarred, flagColor } of changed) {
      const message = this.vault.get<MessageRecord>(name)
      if (!message?.there) continue
      const marks = { isRead, isStarred, flagColor }
      this.vault.set(name, { ...message, ...marks, there: { ...message.there, ...marks } })
    }
  }

  /**
   * Messages that aren't where they were: another mail app moved or deleted
   * them. Those that turned up in another folder meanwhile were found there
   * (`add`). `seen`: where each was when it was missed.
   */
  gone(missed: { name: string; path: string; uid: number }[]) {
    for (const { name, path, uid } of missed) {
      const message = this.vault.get<MessageRecord>(name)
      if (message?.at?.path !== path || message.at.uid !== uid) continue
      this.remove(name, message)
    }
  }

  private remove(name: string, message: MessageRecord) {
    discard(this.vault, blobsOf(message))
    this.vault.set(name, null)
  }

  /** Messages of the provider's Inbox that are here, by Message-ID, for a service without UIDs. */
  inInbox(messageIds: string[]) {
    const here = new Map<string, { name: string; settled: boolean } & Marks>()
    for (const messageId of messageIds) {
      for (const [name, message] of this.with(messageId)) {
        if (message.mailbox !== this.name || message.source !== 'imap') continue
        if (message.there?.folder === 'sent') continue
        const settled = !this.moved(message) && message.folder === 'inbox'
        const known = settled && message.there && sameMarks(marksOf(message), message.there)
        here.set(messageId, { name, settled: Boolean(known), ...marksOf(message) })
        break
      }
    }
    return here
  }

  /* -------------------------------- New mail -------------------------------- */

  /** How many more messages this mailbox may keep. */
  get room() {
    const { keepCount } = this.mailbox
    return keepCount === null ? Number.POSITIVE_INFINITY : keepCount - this.kept().length
  }

  private kept() {
    return [...this.messages()].filter(([, { source }]) => source === 'imap')
  }

  /**
   * Files a message that came from a folder at the provider. `uid` null: from
   * a service that knows none. False: it was here already.
   */
  async add(
    folder: Pick<FolderRecord, 'path' | 'folder' | 'customFolderId' | 'uidValidity'>,
    message: ReadMessage,
    info: { uid: number | null; size: number; marks: Marks; history: boolean; large: boolean }
  ) {
    const { path } = folder
    const { uid, marks, history } = info
    const { messageId } = message
    if (this.here(folder, messageId, uid, message.date)) return false

    const sent = folder.folder === 'sent'
    const where = uid === null ? 'service' : `${path}:${folder.uidValidity}:${uid}`
    let name = messageName(this.name, { id: messageId, place: where, sent })
    // Also in another folder: a message of its own.
    if (this.get(name)) name += `/${path}`
    if (this.get(name)) return false
    if (info.large) message.files = []
    const note = noteOn(message.files, info.large)
    const { contents, blobs } = takeApart(message, `blob/${name}/${where}`, note)
    const place = { folder: folder.folder, customFolderId: folder.customFolderId }
    const record: MessageRecord = {
      ...contents,
      ...place,
      ...marksOf(marks),
      mailbox: this.name,
      source: 'imap',
      previousFolder: null,
      snoozedUntil: null,
      isMuted: Boolean(contents.thread && this.muted.has(contents.thread)),
      addedAt: new Date().toISOString(),
      size: info.size,
      labelIds: [],
      filteredBy: null,
      rulesWaiting: null,
      inviteResponse: null,
      sending: null,
      sendError: null,
      at: { path, uid },
      there: { ...marksOf(marks), ...place },
    }
    if (record.folder === 'inbox') {
      // A reply in a conversation that was muted skips the Inbox, and the rules.
      if (record.isMuted) moveTo(record, 'archive')
      else if (!history) {
        const rules = rulesInOrder(this.vault).filter((rule) => rule.enabled)
        const subject = subjectOf(message, this.vault.numberOf(this.name))
        const { matched, waiting } = await matchingRules(rules, subject)
        followRules(this.vault, matched, record)
        if (waiting.length && record.folder === 'inbox') {
          record.rulesWaiting = waiting.map(({ id }) => id)
        }
      }
    }
    this.index(name, record)
    this.found.push([name, record])
    this.blobs.push(...blobs)
    this.bytes += blobs.reduce((sum, { bytes }) => sum + bytes.length, 0)
    return true
  }

  /** Whether a message is here already. Then what's new about it is noted. */
  private here(
    folder: Pick<FolderRecord, 'path' | 'folder' | 'customFolderId'>,
    messageId: string | null,
    uid: number | null,
    date: string | null
  ) {
    const { path } = folder
    if (uid && this.byPlace.has(this.place(path, uid))) return true
    const removal = messageId && this.removed.get(messageId)
    if (removal) {
      // Deleted here already. Now it's known what to delete there.
      const record = this.vault.get<RemovalRecord>(removal)
      if (record && uid) this.vault.set(removal, { ...record, path, uid })
      return true
    }
    const at = { path, uid }
    const place = { folder: folder.folder, customFolderId: folder.customFolderId }
    for (const [name, message] of this.with(messageId)) {
      const own = message.mailbox === this.name
      if (own && message.at?.path === path && (message.at.uid === null || uid === null)) {
        // The website brought it in, or a move whose UID the provider didn't say.
        if (message.at.uid === null && uid) this.locate(name, { ...message, at })
        return true
      }
      if (folder.folder === 'sent' && message.source === 'composed' && message.folder !== 'sent') {
        if (!['scheduled', 'drafts'].includes(message.folder)) continue
        // It went, whatever was known until now: this is its copy.
        this.locate(name, {
          ...message,
          ...{ folder: 'sent', customFolderId: null, sending: null, sendError: null },
          ...{ mailbox: this.name, at, there: { ...marksOf(message), ...place } },
          date: date ?? message.date,
        })
        return true
      }
      if (message.folder !== folder.folder) continue
      if (folder.folder === 'custom' && message.customFolderId !== folder.customFolderId) continue
      // Sent or moved here from Chatter, or the same mail in two mailboxes.
      if (own ? !message.at?.uid && uid : !message.at && uid) {
        this.locate(name, {
          ...message,
          ...{ mailbox: this.name, at, there: { ...marksOf(message), ...place } },
        })
      }
      return true
    }
    return false
  }

  private locate(name: string, message: MessageRecord) {
    const pending = this.found.find(([one]) => one === name)
    if (pending) pending[1] = message
    else this.vault.set(name, message)
    this.index(name, message)
  }

  /**
   * A message that another mail app moved here, from where it was missed: it
   * keeps its labels. False: it isn't one of those.
   */
  movedHere(
    folder: FolderState,
    messageId: string | null,
    uid: number,
    marks: Marks,
    missed: ReadonlyMap<string, { path: string; uid: number }>
  ) {
    for (const [name, message] of this.with(messageId)) {
      const was = missed.get(name)
      if (!was || message.at?.path !== was.path || message.at.uid !== was.uid) continue
      const now = {
        ...marksOf(marks),
        folder: folder.folder,
        customFolderId: folder.customFolderId,
      }
      const moved = { ...message, ...marksOf(marks) }
      if (isElsewhere(moved, now.folder, now.customFolderId ?? undefined)) {
        moveTo(moved, now.folder, now.customFolderId ?? undefined)
      }
      this.locate(name, { ...moved, at: { path: folder.path, uid }, there: now })
      return true
    }
    return false
  }

  /* ---------------------------------- Saving --------------------------------- */

  /** Gives the vault what came in, if there's enough of it. */
  async settle() {
    const due =
      this.bytes >= BATCH_BYTES ||
      this.found.length >= BATCH_MESSAGES ||
      (this.found.length > 0 && Date.now() - this.since >= BATCH_MS)
    if (due) await this.commit()
  }

  /**
   * Gives the vault what came in, and only then how far its folder is: stopped
   * anywhere, the same mail comes again and is known.
   */
  async commit() {
    const { blobs, found } = this
    this.blobs = []
    this.found = []
    this.bytes = 0
    this.since = Date.now()
    if (blobs.length) await this.vault.putBlobs(blobs)
    for (const [name, record] of found) this.vault.set(name, record)
    for (const state of this.folderStates.values()) {
      const { name, held, ...record } = state
      void held
      const before = this.vault.get<FolderRecord>(name)
      if (JSON.stringify(before) !== JSON.stringify(record)) this.vault.set(name, record)
    }
    await this.vault.flush()
    await sweep(this.vault)
  }

  /**
   * Keeps the mailbox to what it should keep: the oldest go, from Chatter only.
   * Each folder's cursor moves up to what's left, so they come back if it may
   * keep more later.
   */
  trim() {
    const { keepCount } = this.mailbox
    if (keepCount === null) return
    const kept = this.kept()
    const extra = kept.length - keepCount
    if (extra <= 0) return
    const paths = new Set<string>()
    kept.sort(([, a], [, b]) => Date.parse(a.date) - Date.parse(b.date))
    for (const [name, message] of kept.slice(0, extra)) {
      if (message.at) paths.add(message.at.path)
      this.remove(name, message)
    }
    for (const path of paths) {
      const name = folderName(this.name, path)
      const folder = this.folderStates.get(name) ?? this.vault.get<FolderRecord>(name)
      if (!folder) continue
      const uids = [...this.messages()].flatMap(([, { at }]) => (at?.path === path && at.uid) || [])
      const moved = {
        oldestUid: uids.length ? Math.min(...uids) : (folder.lastUid ?? 0) + 1,
        backfilled: false,
      }
      const state = this.folderStates.get(name)
      if (state) Object.assign(state, moved)
      else this.vault.set(name, { ...folder, ...moved })
    }
  }
}

const place = ({ folder, customFolderId }: { folder: Folder; customFolderId: number | null }) => ({
  folder,
  customFolderId,
})
