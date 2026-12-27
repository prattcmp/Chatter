/**
 * A person's Private mail, as one of their devices has it: every item open in
 * memory, a copy on the device itself, and the sealed pieces on the Chatter
 * server that keep their devices alike (seal.ts says what the server sees).
 *
 * - An item is small and changes: what a list shows of a message and where it
 *   is, a mailbox, a label. Changes are made here at once, also offline, and go
 *   to the server with the next `flush`.
 * - A blob is large and stays as it is: a message's text, a part of a file. It
 *   goes to the server before the item that names it, and is fetched when it's
 *   needed.
 *
 * The server counts the writes to a vault and takes one only from a device that
 * has the item's latest state. Of two devices that change the same item, the
 * second hears of the first's change and puts the two together (`merge`). With
 * `claim`, only one of them gets to make its change at all.
 *
 * Every item carries its own count of versions, sealed: the server can't bring
 * back an older one.
 */
import { DecryptError } from '../../e2ee/primitives.js'
import {
  type MailVaultKeys,
  b64,
  numberOf,
  openItem,
  openPiece,
  pieceId,
  sealItem,
  sealPiece,
  unb64,
} from './seal.js'

/** A request to the Chatter server that doesn't say who's asking (POST /m/<operation>). */
export type Anonymous = <T>(operation: string, body: object) => Promise<T>

/** An item as a device keeps it. */
export type Row = {
  id: string
  name: string
  /** Null: it was deleted. That stays for a while, so the other devices hear of it. */
  value: unknown
  /** How often it has changed. */
  version: number
  /** Which of the vault's writes it came with. 0: the server doesn't have it. */
  seq: number
  /** Changed here since, from this: the server hasn't got that yet. */
  before?: { value: unknown }
}

export type Kept = { rows: Row[]; seq: number; syncedAt: number }

/** Where a device keeps its copy. It protects what it writes itself. */
export interface VaultStore {
  load(): Promise<Kept | null>
  /** `rows`: those that changed. `whole`: they're all there is. */
  save(rows: Row[], seq: number, syncedAt: number, whole?: boolean): Promise<void>
  /** Blobs kept on the device, sealed as they are on the server. */
  blob(id: string): Promise<Uint8Array | null>
  keepBlob(id: string, sealed: Uint8Array): Promise<void>
  dropBlobs(ids: string[]): Promise<void>
}

/** Puts together what two devices made of the same item. `before`: what both started from. */
export type Merge = (name: string, before: unknown, mine: unknown, theirs: unknown) => unknown

type Sealed = { name: string; value: unknown; version: number }
type Written = {
  saved: { key: string; seq: number }[]
  conflicts: { key: string; seq: number; body: string | null }[]
}

/** Most of each the server takes at once (validators/anonymous.ts). */
const WRITE_ITEMS = 100
const BLOBS_AT_ONCE = 50
const BLOB_CHARACTERS = 8_000_000
/** A blob's most bytes, sealed: what's larger is cut in parts (`parts`). */
export const PART_BYTES = 4 * 1024 * 1024
/** Blobs kept in memory, newest last. */
const REMEMBERED = 60
const REMEMBERED_BYTES = 256 * 1024

/** A device that was away this long starts over: what was deleted is forgotten for good after longer. */
const AWAY_MS = 45 * 24 * 60 * 60_000
const FORGET_AFTER_MS = 60 * 24 * 60 * 60_000

/** What the server is told of a deleted item, besides that it changed. */
type Gone = { gone: string }
const isGone = (value: unknown): value is Gone | null =>
  value === null || (typeof value === 'object' && 'gone' in (value as object))

const shuffled = <T>(list: T[]) => {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** The first part of a name: "message/…" is a message. */
export const kindOf = (name: string) => name.slice(0, name.indexOf('/'))

export class MailVault {
  private rows = new Map<string, Row>()
  private kinds = new Map<string, Map<string, Row>>()
  private numbers = new Map<number, string>()
  private ids = new Map<string, string>()
  private changed = new Set<string>()
  /** What was last given to the server, in case its answer never comes. */
  private given = new Map<string, unknown>()
  /** Not in the device's own copy yet. */
  private unsaved = new Set<string>()
  private seq = 0
  private syncedAt = 0
  private blobs = new Map<string, Uint8Array>()
  private listeners = new Set<(names: string[]) => void>()
  private readonly keys: MailVaultKeys
  private readonly store: VaultStore
  readonly ask: Anonymous
  private readonly merge: Merge
  private queue: Promise<unknown> = Promise.resolve()

  private constructor(keys: MailVaultKeys, store: VaultStore, ask: Anonymous, merge: Merge) {
    this.keys = keys
    this.store = store
    this.ask = ask
    this.merge = merge
  }

  static async open(keys: MailVaultKeys, store: VaultStore, ask: Anonymous, merge: Merge) {
    const vault = new MailVault(keys, store, ask, merge)
    const kept = await store.load()
    if (kept) {
      for (const row of kept.rows) vault.put(row)
      vault.seq = kept.seq
      vault.syncedAt = kept.syncedAt
    }
    return vault
  }

  /** What opens this vault on the server. */
  get access() {
    return { id: this.keys.id, token: this.keys.token }
  }

  /* --------------------------------- Reading -------------------------------- */

  /** An item's id on the server, for its name. */
  idOf(name: string) {
    let id = this.ids.get(name)
    if (!id) this.ids.set(name, (id = pieceId(this.keys, name)))
    return id
  }

  numberOf(name: string) {
    return numberOf(this.idOf(name))
  }

  get<T>(name: string): T | null {
    const value = this.rows.get(this.idOf(name))?.value
    return isGone(value) || value === undefined ? null : (value as T)
  }

  /** The name of the item with this number. */
  nameOf(number: number): string | null {
    const id = this.numbers.get(number)
    const row = id && this.rows.get(id)
    return row && !isGone(row.value) ? row.name : null
  }

  /** Every item of a kind. */
  *all<T>(kind: string): Generator<[name: string, value: T]> {
    for (const row of this.kinds.get(kind)?.values() ?? []) {
      if (!isGone(row.value)) yield [row.name, row.value as T]
    }
  }

  /** Items of a kind that came with a write after `seq`, the oldest first, `most` of them. */
  changedSince(kind: string, seq: number, most: number) {
    const rows = [...(this.kinds.get(kind)?.values() ?? [])]
      .filter((row) => row.seq > seq && !isGone(row.value))
      .sort((a, b) => a.seq - b.seq)
    const page = rows.slice(0, most)
    return {
      rows: page.map(({ name }) => name),
      seq: page.at(-1)?.seq ?? seq,
      more: rows.length > page.length,
    }
  }

  /** Called with the names of what changed, whoever changed it. */
  onChange(listener: (names: string[]) => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private tell(names: string[]) {
    if (names.length) for (const listener of this.listeners) listener(names)
  }

  private put(row: Row) {
    this.rows.set(row.id, row)
    this.ids.set(row.name, row.id)
    this.numbers.set(numberOf(row.id), row.id)
    const kind = kindOf(row.name)
    if (!this.kinds.has(kind)) this.kinds.set(kind, new Map())
    this.kinds.get(kind)!.set(row.id, row)
    if (row.before) this.changed.add(row.id)
    else this.changed.delete(row.id)
  }

  private take(row: Row) {
    this.put(row)
    this.unsaved.add(row.id)
  }

  /* -------------------------------- Changing -------------------------------- */

  /** Changes an item here at once. `flush` gives it to the server. */
  set(name: string, value: object | null) {
    const id = this.idOf(name)
    const row = this.rows.get(id)
    if (!row && value === null) return
    const before = row?.before ?? { value: row && !isGone(row.value) ? row.value : null }
    this.take({
      id,
      name,
      value: value ?? ({ gone: new Date().toISOString() } satisfies Gone),
      version: row?.version ?? 0,
      seq: row?.seq ?? 0,
      before,
    })
    this.tell([name])
  }

  /** Whether something here has yet to reach the server. */
  get waiting() {
    return this.changed.size > 0
  }

  /** Writes what changed to the device's own copy. */
  async save() {
    if (!this.unsaved.size) return
    const rows = [...this.unsaved].flatMap((id) => this.rows.get(id) ?? [])
    this.unsaved.clear()
    await this.store.save(rows, this.seq, this.syncedAt)
  }

  /** All of it, for a device's own copy that this vault only read so far. */
  async saveWhole() {
    this.unsaved.clear()
    await this.store.save([...this.rows.values()], this.seq, this.syncedAt, true)
  }

  /** Whether it's ever been in touch with the server, on this device. */
  get known() {
    return this.syncedAt > 0
  }

  /** One conversation with the server at a time: what comes back is taken in order. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work)
    this.queue = next.catch(() => undefined)
    return next
  }

  /** Gives the server everything that was changed here. */
  flush() {
    return this.inTurn(() => this.flushNow())
  }

  private async flushNow() {
    // A change made again and again elsewhere doesn't hold this up for ever.
    for (let round = 0; this.changed.size && round < 50; round++) {
      const ids = shuffled([...this.changed]).slice(0, WRITE_ITEMS)
      const sent = new Map(ids.map((id) => [id, this.rows.get(id)!]))
      const items = await Promise.all(
        [...sent.values()].map(async ({ id, name, value, version, seq }) => ({
          key: id,
          base: seq,
          body: await sealItem(this.keys, id, { name, value, version: version + 1 }),
        }))
      )
      for (const [id, { value }] of sent) this.given.set(id, value)
      const { saved, conflicts } = await this.ask<Written>('vault/write', { ...this.access, items })
      for (const { key, seq } of saved) this.reached(sent.get(key)!, seq)
      for (const { key, seq, body } of conflicts) await this.meet(key, seq, body)
    }
    await this.save()
  }

  /** The server has it as it was `sent`. It may have changed here again since. */
  private reached(sent: Row, seq: number) {
    this.given.delete(sent.id)
    const now = this.rows.get(sent.id)!
    const row = withoutChange({ ...now, seq, version: sent.version + 1 })
    this.take(now.value === sent.value ? row : { ...row, before: { value: sent.value } })
  }

  /** Another device was first. `body` null: the server has no such item (any more). */
  private async meet(id: string, seq: number, body: string | null) {
    const mine = this.rows.get(id)!
    if (body === null) {
      // It was deleted, and forgotten since. Something new is written as new,
      // also if it was here once and deleted then.
      const deleted = mine.seq > 0 && mine.before?.value !== null
      this.take(deleted ? { ...withoutChange(mine), value: null, seq: 0 } : { ...mine, seq: 0 })
      if (deleted) this.tell([mine.name])
      return
    }
    await this.accept(id, seq, body)
  }

  /* --------------------------------- Syncing -------------------------------- */

  /**
   * Gives the server what changed here, and takes in what other devices
   * changed. Answers with the names of those items.
   */
  sync(): Promise<string[]> {
    return this.inTurn(async () => {
      if (this.seq && Date.now() - this.syncedAt > AWAY_MS) await this.startOver()
      await this.flushNow()
      const names: string[] = []
      for (let more = true; more;) {
        const page = await this.ask<{
          items: { key: string; seq: number; body: string }[]
          more: boolean
        }>('vault/read', { ...this.access, after: this.seq })
        const taken = await Promise.all(
          page.items.map(({ key, seq, body }) => this.accept(key, seq, body, false))
        )
        const changed = taken.flatMap((name) => name ?? [])
        names.push(...changed)
        this.seq = page.items.reduce((max, { seq }) => Math.max(max, seq), this.seq)
        more = page.more
        this.tell(changed)
      }
      this.syncedAt = Date.now()
      const rows = [...this.unsaved].flatMap((id) => this.rows.get(id) ?? [])
      this.unsaved.clear()
      await this.store.save(rows, this.seq, this.syncedAt)
      await this.forget()
      return names
    })
  }

  /** Too long away to know what was deleted: everything again, but for what was changed here. */
  private async startOver() {
    const mine = [...this.changed].map((id) => this.rows.get(id)!)
    this.rows.clear()
    this.kinds.clear()
    this.numbers.clear()
    this.changed.clear()
    this.unsaved.clear()
    this.seq = 0
    for (const row of mine) this.put(row)
    await this.store.save(mine, 0, this.syncedAt, true)
  }

  /** An item as the server has it now. Answers with its name if that changed anything here. */
  private async accept(id: string, seq: number, body: string, tell = true) {
    const now = this.rows.get(id)
    if (now && now.seq >= seq) return null
    let theirs: Sealed
    try {
      theirs = await openItem<Sealed>(this.keys, id, body)
    } catch (error) {
      if (!(error instanceof DecryptError) && !(error instanceof SyntaxError)) throw error
      return null // Not something one of this person's devices wrote.
    }
    if (now && now.seq > 0 && theirs.version <= now.version) {
      // An older one, passed off as new. Ours is written over it.
      this.take({ ...now, seq, before: now.before ?? { value: now.value } })
      return null
    }
    const { name, value, version } = theirs
    const row: Row = { id, name, value, version, seq }
    // What this device wrote itself, though it never heard that it arrived.
    const given = this.given.get(id)
    const own = given !== undefined && JSON.stringify(given) === JSON.stringify(value)
    this.given.delete(id)
    if (now?.before) {
      const start = own ? value : now.before.value
      const merged = this.merge(
        name,
        isGone(start) ? null : start,
        isGone(now.value) ? null : now.value,
        isGone(value) ? null : value
      )
      const same = merged === value || (merged === null && isGone(value))
      if (!same) {
        row.value = merged ?? { gone: new Date().toISOString() }
        row.before = { value: isGone(value) ? null : value }
      }
    }
    this.take(row)
    if (tell) this.tell([name])
    return name
  }

  /**
   * Makes a change only if no other device has changed the item since this one
   * last heard of it. True: it's made, and every other device will see it.
   * `change` gives null to leave it. Needs the server.
   */
  claim<T extends object>(name: string, change: (now: T) => T | null): Promise<boolean> {
    return this.inTurn(async () => {
      const id = this.idOf(name)
      // What's only here goes first: a claim has nothing to be merged with.
      if (this.changed.has(id)) await this.flushNow()
      const row = this.rows.get(id)
      if (!row || isGone(row.value) || this.changed.has(id)) return false
      const value = change(row.value as T)
      if (!value) return false
      const version = row.version + 1
      const body = await sealItem(this.keys, id, { name, value, version })
      const items = [{ key: id, base: row.seq, body }]
      const { saved, conflicts } = await this.ask<Written>('vault/write', { ...this.access, items })
      if (saved.length) this.take({ id, name, value, version, seq: saved[0].seq })
      else await this.meet(id, conflicts[0].seq, conflicts[0].body)
      this.tell([name])
      await this.save()
      return saved.length > 0
    })
  }

  /** Lets the server drop what was deleted long ago, once all devices must have heard of it. */
  private async forget() {
    const old = Date.now() - FORGET_AFTER_MS
    const rows = [...this.rows.values()].filter(
      ({ value, before, seq }) =>
        !before && isGone(value) && (!value || !seq || Date.parse(value.gone) < old)
    )
    if (!rows.length) return
    const there = rows.filter((row) => row.seq > 0)
    for (let at = 0; at < there.length; at += WRITE_ITEMS) {
      const items = there.slice(at, at + WRITE_ITEMS).map(({ id, seq }) => ({ key: id, base: seq }))
      await this.ask('vault/forget', { ...this.access, items })
    }
    for (const row of rows) {
      this.rows.delete(row.id)
      this.kinds.get(kindOf(row.name))?.delete(row.id)
      this.numbers.delete(numberOf(row.id))
    }
    await this.store.save([...this.rows.values()], this.seq, this.syncedAt, true)
  }

  /* ---------------------------------- Blobs --------------------------------- */

  /**
   * Seals blobs and gives them to the server, several at once and in no order
   * of theirs. One that's there already stays as it is. `keep`: this device
   * keeps a copy.
   */
  async putBlobs(blobs: { name: string; bytes: Uint8Array; keep?: boolean }[]) {
    const sealed = await Promise.all(
      blobs.map(async ({ name, bytes, keep }) => {
        const id = this.idOf(name)
        const piece = await sealPiece(this.keys, 'blob', id, bytes)
        if (keep) await this.store.keepBlob(id, piece)
        return { key: id, body: b64(piece) }
      })
    )
    let batch: typeof sealed = []
    let size = 0
    const send = async () => {
      if (batch.length) await this.ask('vault/blobs/put', { ...this.access, blobs: batch })
      batch = []
      size = 0
    }
    for (const one of shuffled(sealed)) {
      if (batch.length >= BLOBS_AT_ONCE || size + one.body.length > BLOB_CHARACTERS) await send()
      batch.push(one)
      size += one.body.length
    }
    await send()
  }

  /**
   * Blobs, open. Those the server doesn't have are left out. `keep`: this
   * device keeps a copy of them.
   */
  async getBlobs(names: string[], { keep = false } = {}): Promise<Map<string, Uint8Array>> {
    const found = new Map<string, Uint8Array>()
    const missing = new Map<string, string>()
    for (const name of names) {
      const id = this.idOf(name)
      const here = this.blobs.get(id)
      const kept = here ? null : await this.store.blob(id)
      if (here) found.set(name, here)
      else if (kept)
        found.set(name, this.remember(id, await openPiece(this.keys, 'blob', id, kept)))
      else missing.set(id, name)
    }
    while (missing.size) {
      const keys = shuffled([...missing.keys()]).slice(0, BLOBS_AT_ONCE)
      const reply = await this.ask<{ blobs: { key: string; body: string | null }[] }>(
        'vault/blobs/get',
        { ...this.access, keys }
      )
      // At least one comes each time. The rest didn't fit in the answer.
      if (!reply.blobs.length) break
      for (const { key, body } of reply.blobs) {
        const name = missing.get(key)
        missing.delete(key)
        if (!name || body === null) continue
        const piece = unb64(body)
        found.set(name, this.remember(key, await openPiece(this.keys, 'blob', key, piece)))
        if (keep) await this.store.keepBlob(key, piece)
      }
    }
    return found
  }

  private remember(id: string, bytes: Uint8Array) {
    if (bytes.length > REMEMBERED_BYTES) return bytes
    this.blobs.set(id, bytes)
    if (this.blobs.size > REMEMBERED) this.blobs.delete(this.blobs.keys().next().value!)
    return bytes
  }

  async dropBlobs(names: string[]) {
    const ids = shuffled(names.map((name) => this.idOf(name)))
    for (const id of ids) this.blobs.delete(id)
    await this.store.dropBlobs(ids)
    for (let at = 0; at < ids.length; at += WRITE_ITEMS) {
      const keys = ids.slice(at, at + WRITE_ITEMS)
      await this.ask('vault/blob/remove', { ...this.access, keys })
    }
  }
}

function withoutChange(changed: Row): Row {
  const { id, name, value, version, seq } = changed
  return { id, name, value, version, seq }
}
