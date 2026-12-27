/**
 * One Proton account behind the bridge: its unlocked keys, what's in each
 * mailbox (with the IMAP UIDs given out), and the event loop that keeps it
 * in step with Proton. IMAP sessions read from here and ask it to change
 * things; SMTP sends through it.
 *
 * State is saved through a StateStore (a database row on the server, a file
 * on the desktop); secrets (the session and key passphrase) separately, by
 * whoever owns the account.
 */
import { EventEmitter } from 'node:events'
import type * as openpgp from 'openpgp'
import {
  type ProtonClient,
  type ProtonAddress,
  type ProtonAuth,
  type ProtonLabel,
  type ProtonMessageMetadata,
} from './api.js'
import { type AddressKeys, unlockAddressKeys, unlockUserKeys } from './crypto.js'
import {
  LABEL,
  LABEL_TYPE,
  SYSTEM_IDS,
  type StoredLabel,
  expungeAction,
  isAdditive,
  labelForMailbox,
  parseUserMailbox,
} from './mailboxes.js'
import { buildRfc822, encryptForImport } from './rfc822.js'
import { parseFields, parseMime } from './mime.js'

/* ---------------------------------- State --------------------------------- */

/** What the bridge keeps per message: Proton's metadata, trimmed. */
export type Meta = {
  id: string
  addressId: string
  labelIds: string[]
  flags: number
  unread: boolean
  replied: boolean
  time: number
  size: number
  subject: string
  from: string
  to: string
  cc: string
  bcc: string
  externalId: string | null
}

export type MailboxState = { uidValidity: number; uidNext: number; uids: number[]; ids: string[] }

export type AccountState = {
  version: 1
  userId: string
  primaryEmail: string
  displayName: string
  addresses: { id: string; email: string; send: boolean; displayName: string }[]
  eventId: string | null
  labels: Record<string, StoredLabel>
  mailboxes: Record<string, MailboxState>
  messages: Record<string, Meta>
  /** IMAP keywords (Apple Mail's flag colors and such), kept here only. */
  keywords: Record<string, string[]>
  /** \Deleted, per mailbox, until EXPUNGE. */
  deleted: Record<string, string[]>
  /** Exact RFC822 sizes, once a message has been built. */
  sizes: Record<string, number>
  /** Bumped on a full resync, so UIDVALIDITY changes. */
  generation: number
}

export type AccountSecrets = { auth: ProtonAuth; keyPass: string }

export interface StateStore {
  save(state: AccountState): Promise<void>
}

export function emptyState(userId: string, primaryEmail: string, displayName = ''): AccountState {
  return {
    version: 1,
    userId,
    primaryEmail,
    displayName,
    addresses: [],
    eventId: null,
    labels: {},
    mailboxes: {},
    messages: {},
    keywords: {},
    deleted: {},
    sizes: {},
    generation: 0,
  }
}

const fmt = (entries: { Name?: string; Address: string }[] | undefined) =>
  (entries ?? [])
    .map((e) => (e.Name ? `"${e.Name.replace(/["\\]/g, '')}" <${e.Address}>` : e.Address))
    .join(', ')

export function toMeta(m: ProtonMessageMetadata): Meta {
  return {
    id: m.ID,
    addressId: m.AddressID,
    labelIds: [...(m.LabelIDs ?? [])],
    flags: m.Flags,
    unread: Boolean(m.Unread),
    replied: Boolean(m.IsReplied || m.IsRepliedAll),
    time: m.Time,
    size: m.Size,
    subject: m.Subject ?? '',
    from: fmt(m.Sender ? [m.Sender] : []),
    to: fmt(m.ToList),
    cc: fmt(m.CCList),
    bcc: fmt(m.BCCList),
    externalId: m.ExternalID ?? null,
  }
}

/**
 * The state without what messages say: no subjects, people or Message-IDs.
 * Mail opens and syncs the same. Only searching for those from another mail
 * app finds just the messages that came since the bridge started.
 */
export function withoutContent(state: AccountState): AccountState {
  const blank = { subject: '', from: '', to: '', cc: '', bcc: '', externalId: null }
  return {
    ...state,
    messages: Object.fromEntries(
      Object.entries(state.messages ?? {}).map(([id, meta]) => [id, { ...meta, ...blank }])
    ),
  }
}

const FLAG_RECEIVED = 1
const FLAG_SENT = 2
export const isDraft = (meta: Meta) => (meta.flags & (FLAG_RECEIVED | FLAG_SENT)) === 0

/** The IMAP flags of a message, as seen from one mailbox. */
export function imapFlags(state: AccountState, meta: Meta, labelId: string) {
  const flags: string[] = []
  if (!meta.unread) flags.push('\\Seen')
  if (meta.labelIds.includes(LABEL.starred)) flags.push('\\Flagged')
  if (meta.replied) flags.push('\\Answered')
  if (isDraft(meta)) flags.push('\\Draft')
  if (state.deleted[labelId]?.includes(meta.id)) flags.push('\\Deleted')
  flags.push(...(state.keywords[meta.id] ?? []))
  return flags
}

/* --------------------------------- Account -------------------------------- */

export type AccountOptions = {
  /** How often to ask Proton for changes. */
  pollMs?: number
  /** Most bytes of built messages kept in memory. */
  cacheBytes?: number
  log?: (message: string, error?: unknown) => void
}

/** A promise chain: one mutation of the state at a time. */
class Lock {
  private tail: Promise<unknown> = Promise.resolve()
  run<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work, work)
    this.tail = next.catch(() => undefined)
    return next
  }
}

export class ProtonAccount extends EventEmitter {
  readonly lock = new Lock()
  private userKeys: openpgp.PrivateKey[] = []
  private addressKeys = new Map<string, AddressKeys>()
  private timer: NodeJS.Timeout | null = null
  private saveTimer: NodeJS.Timeout | null = null
  private cache = new Map<string, Buffer>()
  private cacheSize = 0
  private building = new Map<string, Promise<Buffer>>()
  /** Message-Ids of mail sent through SMTP lately → the Proton message (APPEND to Sent dedupe). */
  private recentlySent = new Map<string, { id: string; at: number }>()
  private stopped = false
  lastError: string | null = null

  constructor(
    readonly id: string,
    readonly client: ProtonClient,
    private readonly secrets: AccountSecrets,
    readonly state: AccountState,
    private readonly store: StateStore,
    private readonly options: AccountOptions = {}
  ) {
    super()
    this.setMaxListeners(0)
  }

  get keyPass() {
    return this.secrets.keyPass
  }

  get email() {
    return this.state.primaryEmail
  }

  /** Every address that logs in to this account over IMAP/SMTP. */
  get emails() {
    return [this.state.primaryEmail, ...this.state.addresses.map((a) => a.email)].map((e) =>
      e.toLowerCase()
    )
  }

  private log(message: string, error?: unknown) {
    this.options.log?.(`[proton ${this.state.primaryEmail}] ${message}`, error)
  }

  /* ------------------------------- Lifecycle ------------------------------ */

  /** Unlocks the keys, syncs, and starts following Proton's events. */
  async start() {
    await this.unlock()
    await this.lock.run(() => (this.state.eventId ? this.pollEvents() : this.fullSync()))
    this.schedule()
  }

  async stop() {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    await this.flush()
  }

  private schedule() {
    if (this.stopped) return
    this.timer = setTimeout(() => {
      void this.poll().finally(() => this.schedule())
    }, this.options.pollMs ?? 20_000)
    this.timer.unref?.()
  }

  /** Asks Proton for changes now (also after the bridge changed something). */
  async poll() {
    try {
      await this.lock.run(() => this.pollEvents())
      this.lastError = null
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
      this.log('Polling failed', error)
    }
  }

  async unlock() {
    const user = await this.client.user()
    this.userKeys = await unlockUserKeys(user.Keys, this.secrets.keyPass)
    await this.refreshAddresses(await this.client.addresses())
    this.state.userId = user.ID
    this.state.displayName = user.DisplayName || user.Name
  }

  private async refreshAddresses(addresses: ProtonAddress[]) {
    this.addressKeys.clear()
    const enabled = addresses.filter((a) => a.Status === 1).sort((a, b) => a.Order - b.Order)
    for (const address of enabled) {
      this.addressKeys.set(
        address.ID,
        await unlockAddressKeys(address, this.userKeys, this.secrets.keyPass)
      )
    }
    this.state.addresses = enabled.map((a) => ({
      id: a.ID,
      email: a.Email,
      send: Boolean(a.Send),
      displayName: a.DisplayName,
    }))
    if (enabled[0]) this.state.primaryEmail = enabled[0].Email
  }

  /** An address's keys (by id), primary first; every key we have as a fallback. */
  keysFor(addressId: string) {
    const own = this.addressKeys.get(addressId)?.keys ?? []
    const rest = [...this.addressKeys.values()].flatMap((a) => a.keys)
    return [...own, ...rest.filter((k) => !own.includes(k))]
  }

  /** The address to send as, by email (any case). */
  sendingAddress(email: string) {
    const wanted = email.toLowerCase()
    for (const entry of this.addressKeys.values()) {
      if (entry.address.Email.toLowerCase() === wanted && entry.address.Send && entry.keys.length) {
        return entry
      }
    }
    return null
  }

  primaryAddress() {
    return [...this.addressKeys.values()].find((a) => a.keys.length) ?? null
  }

  /* --------------------------------- Saving ------------------------------- */

  private changed(labelIds: Iterable<string> = []) {
    if (!this.saveTimer) {
      this.saveTimer = setTimeout(() => void this.flush(), 1000)
      this.saveTimer.unref?.()
    }
    const set = new Set(labelIds)
    if (set.size) this.emit('change', set)
  }

  async flush() {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    try {
      await this.store.save(this.state)
    } catch (error) {
      this.log('Saving state failed', error)
    }
  }

  /* --------------------------------- Sync --------------------------------- */

  private uidValidity(labelId: string) {
    // Different per mailbox and per generation; fits in 32 bits.
    let hash = 0
    for (const ch of `${labelId}`) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
    return ((this.state.generation * 7919 + (hash % 7919) + 1) % 0xfffffff0) + 1
  }

  private box(labelId: string) {
    this.state.mailboxes[labelId] ??= {
      uidValidity: this.uidValidity(labelId),
      uidNext: 1,
      uids: [],
      ids: [],
    }
    return this.state.mailboxes[labelId]
  }

  private storeLabels(labels: ProtonLabel[]) {
    for (const label of labels) {
      this.state.labels[label.ID] = {
        id: label.ID,
        name: label.Name,
        path: label.Path || label.Name,
        type: label.Type,
        parentId: label.ParentID,
      }
    }
  }

  /** Everything from scratch: labels, then all message metadata. New UIDVALIDITY. */
  private async fullSync() {
    this.log('Full sync')
    const eventId = await this.client.latestEventId()
    const labels = [
      ...(await this.client.labels(LABEL_TYPE.folder)),
      ...(await this.client.labels(LABEL_TYPE.label)),
    ]
    const keywords = this.state.keywords
    this.state.generation += 1
    this.state.labels = {}
    this.state.mailboxes = {}
    this.state.messages = {}
    this.state.deleted = {}
    this.storeLabels(labels)
    const pageSize = 150
    for (let page = 0; ; page++) {
      const batch = await this.client.messagePage(page, pageSize)
      for (const message of batch) this.applyMeta(toMeta(message))
      if (batch.length < pageSize) break
    }
    for (const id of Object.keys(keywords)) if (!this.state.messages[id]) delete keywords[id]
    this.state.eventId = eventId
    this.changed(Object.keys(this.state.mailboxes))
    await this.flush()
  }

  /** Adds or updates a message: into the mailboxes it's now in, out of the others. */
  private applyMeta(meta: Meta) {
    const before = this.state.messages[meta.id]
    this.state.messages[meta.id] = meta
    const touched = new Set<string>()
    const now = new Set(meta.labelIds.filter((id) => this.isMailbox(id)))
    for (const labelId of before?.labelIds ?? []) {
      if (!now.has(labelId) && this.removeFrom(labelId, meta.id)) touched.add(labelId)
    }
    for (const labelId of now) {
      const box = this.box(labelId)
      if (!box.ids.includes(meta.id)) {
        box.ids.push(meta.id)
        box.uids.push(box.uidNext++)
      }
      touched.add(labelId)
    }
    if (before && before.size !== meta.size) {
      delete this.state.sizes[meta.id]
      this.uncache(meta.id)
    }
    return touched
  }

  private removeFrom(labelId: string, id: string) {
    const box = this.state.mailboxes[labelId]
    if (!box) return false
    const index = box.ids.indexOf(id)
    if (index < 0) return false
    box.ids.splice(index, 1)
    box.uids.splice(index, 1)
    const deleted = this.state.deleted[labelId]
    if (deleted) this.state.deleted[labelId] = deleted.filter((d) => d !== id)
    return true
  }

  private removeMessage(id: string) {
    const meta = this.state.messages[id]
    const touched = new Set<string>()
    for (const labelId of meta?.labelIds ?? Object.keys(this.state.mailboxes)) {
      if (this.removeFrom(labelId, id)) touched.add(labelId)
    }
    delete this.state.messages[id]
    delete this.state.keywords[id]
    delete this.state.sizes[id]
    this.uncache(id)
    return touched
  }

  private isMailbox(labelId: string) {
    return SYSTEM_IDS.has(labelId) || Boolean(this.state.labels[labelId])
  }

  private async pollEvents() {
    if (!this.state.eventId) return this.fullSync()
    const touched = new Set<string>()
    for (let i = 0; i < 50; i++) {
      const event = await this.client.event(this.state.eventId!)
      if (event.Refresh && event.Refresh & 1) return this.fullSync()
      for (const change of event.Labels ?? []) {
        if (change.Action === 0) {
          delete this.state.labels[change.ID]
          delete this.state.mailboxes[change.ID]
          touched.add(change.ID)
        } else if (
          change.Label &&
          [LABEL_TYPE.folder, LABEL_TYPE.label].includes(change.Label.Type as 1 | 3)
        ) {
          this.storeLabels([change.Label])
          touched.add(change.ID)
        }
      }
      for (const change of event.Messages ?? []) {
        const set =
          change.Action === 0
            ? this.removeMessage(change.ID)
            : change.Message
              ? this.applyMeta(this.mergeMeta(change.Message))
              : new Set<string>()
        for (const labelId of set) touched.add(labelId)
      }
      if (event.Addresses?.length) await this.refreshAddresses(await this.client.addresses())
      const moved = event.EventID !== this.state.eventId
      this.state.eventId = event.EventID
      if (!event.More || !moved) break
    }
    this.changed(touched)
  }

  /** Flag-only updates carry partial metadata: keep what we knew. */
  private mergeMeta(message: Partial<ProtonMessageMetadata> & { ID: string }) {
    const before = this.state.messages[message.ID]
    const fresh = toMeta({ ...metaToProton(before), ...message } as ProtonMessageMetadata)
    return fresh
  }

  /* ------------------------------ Mailboxes ------------------------------- */

  mailboxFor(name: string) {
    return labelForMailbox(name, this.state.labels)
  }

  /** UIDs and ids in a mailbox, in UID order. */
  contents(labelId: string) {
    const box = this.box(labelId)
    return {
      uidValidity: box.uidValidity,
      uidNext: box.uidNext,
      uids: [...box.uids],
      ids: [...box.ids],
    }
  }

  async createMailbox(name: string) {
    const parsed = parseUserMailbox(name)
    if (!parsed) throw new Error('New mailboxes go under Folders/ or Labels/.')
    const parts = parsed.path.split('/')
    let parentId: string | undefined
    if (parts.length > 1) {
      if (parsed.type !== LABEL_TYPE.folder) throw new Error('Labels can’t be nested.')
      const parentPath = parts.slice(0, -1).join('/')
      parentId = Object.values(this.state.labels).find(
        (l) => l.type === LABEL_TYPE.folder && l.path === parentPath
      )?.id
      if (!parentId) throw new Error(`No folder ${parentPath} to put it in.`)
    }
    const label = await this.client.createLabel({
      Name: parts.at(-1)!,
      Color: '#7272a7',
      Type: parsed.type,
      ...(parentId ? { ParentID: parentId } : {}),
    })
    await this.lock.run(async () => {
      this.storeLabels([label])
      this.box(label.ID)
      this.changed([label.ID])
    })
  }

  async deleteMailbox(name: string) {
    const labelId = this.mailboxFor(name)
    if (!labelId || SYSTEM_IDS.has(labelId)) throw new Error('This mailbox can’t be deleted.')
    await this.client.deleteLabel(labelId)
    await this.lock.run(async () => {
      delete this.state.labels[labelId]
      delete this.state.mailboxes[labelId]
      this.changed([labelId])
    })
  }

  async renameMailbox(from: string, to: string) {
    const labelId = this.mailboxFor(from)
    const label = labelId ? this.state.labels[labelId] : null
    const target = parseUserMailbox(to)
    if (!label || !target || target.type !== label.type) {
      throw new Error('Only folders and labels can be renamed, within their own kind.')
    }
    const parts = target.path.split('/')
    const parentPath = parts.slice(0, -1).join('/')
    const parentId = parentPath
      ? Object.values(this.state.labels).find(
          (l) => l.type === LABEL_TYPE.folder && l.path === parentPath
        )?.id
      : undefined
    if (parentPath && !parentId) throw new Error(`No folder ${parentPath} to move it into.`)
    const updated = await this.client.updateLabel(label.id, {
      Name: parts.at(-1)!,
      Color: '#7272a7',
      ...(parentId ? { ParentID: parentId } : {}),
    })
    await this.lock.run(async () => {
      this.storeLabels([updated])
      this.changed([label.id])
    })
  }

  /* -------------------------------- Messages ------------------------------ */

  meta(id: string) {
    return this.state.messages[id]
  }

  flagsOf(id: string, labelId: string) {
    const meta = this.state.messages[id]
    return meta ? imapFlags(this.state, meta, labelId) : []
  }

  private uncache(id: string) {
    const cached = this.cache.get(id)
    if (cached) {
      this.cacheSize -= cached.length
      this.cache.delete(id)
    }
  }

  /** The message as RFC822 (built once, then cached). */
  async literal(id: string): Promise<Buffer> {
    const cached = this.cache.get(id)
    if (cached) {
      // Most recently used goes last.
      this.cache.delete(id)
      this.cache.set(id, cached)
      return cached
    }
    let pending = this.building.get(id)
    if (!pending) {
      pending = (async () => {
        const message = await this.client.message(id)
        const built = await buildRfc822(message, this.keysFor(message.AddressID), (attachmentId) =>
          this.client.attachment(attachmentId)
        )
        return built
      })().finally(() => this.building.delete(id))
      this.building.set(id, pending)
    }
    const built = await pending
    if (this.state.sizes[id] !== built.length) {
      this.state.sizes[id] = built.length
      this.changed()
    }
    this.cache.set(id, built)
    this.cacheSize += built.length
    const limit = this.options.cacheBytes ?? 64 * 1024 * 1024
    for (const [key, value] of this.cache) {
      if (this.cacheSize <= limit) break
      this.cache.delete(key)
      this.cacheSize -= value.length
    }
    return built
  }

  /** RFC822.SIZE: exact once built; builds it otherwise, as clients rely on it. */
  async size(id: string) {
    if (this.state.sizes[id] !== undefined) return this.state.sizes[id]
    const literal = await this.literal(id)
    return literal.length
  }

  /** Applies flag changes from STORE. */
  async setFlags(labelId: string, ids: string[], mode: 'add' | 'remove' | 'set', flags: string[]) {
    const lower = new Set(flags.map((f) => f.toLowerCase()))
    const wants = (flag: string) => lower.has(flag.toLowerCase())
    const keywords = flags.filter((f) => !f.startsWith('\\'))
    const metas = ids.map((id) => this.state.messages[id]).filter(Boolean)

    // \Seen and \Flagged go to Proton; the rest stays here.
    const seenTarget = mode === 'set' ? wants('\\Seen') : wants('\\Seen') ? mode === 'add' : null
    const flagTarget =
      mode === 'set' ? wants('\\Flagged') : wants('\\Flagged') ? mode === 'add' : null
    if (seenTarget !== null) {
      const change = metas.filter((m) => m.unread === seenTarget).map((m) => m.id)
      if (change.length)
        await (seenTarget ? this.client.markRead(change) : this.client.markUnread(change))
    }
    if (flagTarget !== null) {
      const change = metas
        .filter((m) => m.labelIds.includes(LABEL.starred) !== flagTarget)
        .map((m) => m.id)
      if (change.length) {
        await (flagTarget
          ? this.client.label(change, LABEL.starred)
          : this.client.unlabel(change, LABEL.starred))
      }
    }

    await this.lock.run(async () => {
      const touched = new Set<string>([labelId])
      for (const meta of metas) {
        const next = { ...meta, labelIds: [...meta.labelIds] }
        if (seenTarget !== null) next.unread = !seenTarget
        if (flagTarget !== null) {
          next.labelIds = next.labelIds.filter((l) => l !== LABEL.starred)
          if (flagTarget) next.labelIds.push(LABEL.starred)
        }
        for (const l of this.applyMeta(next)) touched.add(l)

        const deleteTarget =
          mode === 'set' ? wants('\\Deleted') : wants('\\Deleted') ? mode === 'add' : null
        if (deleteTarget !== null) {
          const list = new Set(this.state.deleted[labelId] ?? [])
          if (deleteTarget) list.add(meta.id)
          else list.delete(meta.id)
          this.state.deleted[labelId] = [...list]
        }
        if (keywords.length || mode === 'set') {
          const current = new Set(mode === 'set' ? [] : (this.state.keywords[meta.id] ?? []))
          for (const keyword of keywords) {
            if (mode === 'remove') current.delete(keyword)
            else current.add(keyword)
          }
          if (current.size) this.state.keywords[meta.id] = [...current]
          else delete this.state.keywords[meta.id]
        }
        for (const l of meta.labelIds) touched.add(l)
      }
      this.changed(touched)
    })
    // Proton's events for this change come in order with earlier ones: wait
    // for them, so an older event can't briefly undo it for the client.
    if (seenTarget !== null || flagTarget !== null) await this.poll()
  }

  /** EXPUNGE: what \Deleted means in this mailbox (see expungeAction). */
  async expunge(labelId: string, only?: Set<string>) {
    const ids = (this.state.deleted[labelId] ?? []).filter(
      (id) => (!only || only.has(id)) && this.state.messages[id]
    )
    if (!ids.length) return []
    const action = expungeAction(labelId, this.state.labels)
    if (action === 'delete') await this.client.deleteMessages(ids)
    else if (action === 'unlabel') await this.client.unlabel(ids, labelId)
    else await this.client.label(ids, LABEL.trash)
    await this.lock.run(async () => {
      const touched = new Set<string>([labelId])
      for (const id of ids) {
        if (action === 'delete') {
          for (const l of this.removeMessage(id)) touched.add(l)
          continue
        }
        const meta = this.state.messages[id]
        const next = { ...meta, labelIds: meta.labelIds.filter((l) => l !== labelId) }
        if (action === 'trash') {
          // Trash takes the message out of every folder (labels stay, as at Proton).
          next.labelIds = next.labelIds.filter(
            (l) => isAdditive(l, this.state.labels) || l === LABEL.allMail
          )
          next.labelIds.push(LABEL.trash)
        }
        for (const l of this.applyMeta(next)) touched.add(l)
      }
      this.state.deleted[labelId] = (this.state.deleted[labelId] ?? []).filter(
        (id) => !ids.includes(id)
      )
      this.changed(touched)
    })
    await this.poll()
    return ids
  }

  /** COPY (move=false) or MOVE between mailboxes. */
  async transfer(fromLabel: string, toLabel: string, ids: string[], move: boolean) {
    const present = ids.filter((id) => this.state.messages[id])
    if (!present.length) return
    if (toLabel !== fromLabel) await this.client.label(present, toLabel)
    const unlabelSource = move && toLabel !== fromLabel && isAdditive(fromLabel, this.state.labels)
    if (unlabelSource) await this.client.unlabel(present, fromLabel)
    await this.lock.run(async () => {
      const touched = new Set<string>([fromLabel, toLabel])
      for (const id of present) {
        const meta = this.state.messages[id]
        let labelIds = meta.labelIds.filter((l) => l !== toLabel)
        // Folders are exclusive: going into one leaves the others.
        if (!isAdditive(toLabel, this.state.labels)) {
          labelIds = labelIds.filter(
            (l) =>
              isAdditive(l, this.state.labels) ||
              l === LABEL.allMail ||
              l === LABEL.allDrafts ||
              l === LABEL.allSent
          )
        }
        labelIds.push(toLabel)
        if (unlabelSource) labelIds = labelIds.filter((l) => l !== fromLabel)
        for (const l of this.applyMeta({ ...meta, labelIds })) touched.add(l)
      }
      this.changed(touched)
    })
    await this.poll()
  }

  /** APPEND: imports the message into the mailbox, returns its Proton id. */
  async append(labelId: string, literal: Buffer, flags: string[]) {
    const fields = parseFields(parseMime(literal).header.toString('latin1'))
    const messageId = fields.find(([n]) => n === 'message-id')?.[1]?.trim()

    // A copy of mail just sent through SMTP: Proton already filed it in Sent.
    if (labelId === LABEL.sent && messageId) {
      this.pruneSent()
      const sent = this.recentlySent.get(messageId)
      if (sent && this.state.messages[sent.id]) return sent.id
    }

    const fromHeader = fields.find(([n]) => n === 'from')?.[1] ?? ''
    const address =
      this.state.addresses.find((a) => fromHeader.toLowerCase().includes(a.email.toLowerCase())) ??
      this.state.addresses[0]
    const keys = address ? this.keysFor(address.id) : []
    if (!address || !keys.length) throw new Error('No unlocked address to file the message under.')

    const encrypted = await encryptForImport(literal, keys[0])
    const lower = flags.map((f) => f.toLowerCase())
    const draft = labelId === LABEL.drafts || lower.includes('\\draft')
    const messageFlags = draft ? 0 : labelId === LABEL.sent ? FLAG_SENT : FLAG_RECEIVED
    const labelIds = [labelId]
    if (lower.includes('\\flagged') && labelId !== LABEL.starred) labelIds.push(LABEL.starred)
    const [id] = await this.client.importMessages([
      {
        encrypted,
        metadata: {
          AddressID: address.id,
          LabelIDs: labelIds,
          Unread: lower.includes('\\seen') ? 0 : 1,
          Flags: messageFlags,
        },
      },
    ])
    const message = await this.client.message(id)
    await this.lock.run(async () => {
      const touched = this.applyMeta(toMeta(message))
      const keywords = flags.filter((f) => !f.startsWith('\\'))
      if (keywords.length) this.state.keywords[id] = keywords
      this.changed(touched)
    })
    await this.poll()
    return id
  }

  /** Remembers a sent message, for the APPEND-to-Sent that clients do after sending. */
  rememberSent(messageId: string, protonId: string) {
    this.pruneSent()
    this.recentlySent.set(messageId.trim(), { id: protonId, at: Date.now() })
  }

  private pruneSent() {
    const cutoff = Date.now() - 15 * 60_000
    for (const [key, value] of this.recentlySent)
      if (value.at < cutoff) this.recentlySent.delete(key)
  }

  /** Adds a message we just made (sent) without waiting for the event. */
  async noteMessage(id: string) {
    const message = await this.client.message(id)
    await this.lock.run(async () => this.changed(this.applyMeta(toMeta(message))))
  }

  /** Logs out at Proton (when the account is removed). */
  async signOut() {
    await this.stop()
    try {
      await this.client.logout()
    } catch (error) {
      this.log('Logout at Proton failed', error)
    }
  }
}

/** Back to Proton's shape, to merge a partial update into what we knew. */
function metaToProton(meta: Meta | undefined): Partial<ProtonMessageMetadata> {
  if (!meta) return {}
  return {
    ID: meta.id,
    AddressID: meta.addressId,
    LabelIDs: meta.labelIds,
    Flags: meta.flags,
    Unread: meta.unread ? 1 : 0,
    IsReplied: meta.replied ? 1 : 0,
    Time: meta.time,
    Size: meta.size,
    Subject: meta.subject,
    ExternalID: meta.externalId,
    // Addresses are kept formatted; re-parsing isn't needed for a flag update.
    Sender: meta.from ? { Name: '', Address: meta.from } : undefined,
    ToList: meta.to ? [{ Name: '', Address: meta.to }] : [],
    CCList: meta.cc ? [{ Name: '', Address: meta.cc }] : [],
    BCCList: meta.bcc ? [{ Name: '', Address: meta.bcc }] : [],
  } as Partial<ProtonMessageMetadata>
}

export type { ProtonAuth }
