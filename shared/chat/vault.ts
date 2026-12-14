/**
 * The state one person's browsers share: chats, keys, names and history.
 * The server stores it encrypted, under an id it can't connect to them.
 */
import { fromB64, toB64, utf8 } from '../e2ee/bytes.js'
import { hmacSha256 } from '../e2ee/primitives.js'
import { type VaultKeys, openItem, openVaultBlob, sealItem, sealVaultBlob } from './protocol.js'

export type Anonymous = <T>(operation: string, body: object) => Promise<T>

/** This browser's own encrypted storage. */
export type LocalStore = {
  get<T>(key: string): Promise<T | null>
  put(key: string, value: unknown): Promise<unknown>
  delete(key: string): Promise<unknown>
}

/**
 * `v` counts the item's versions, inside the sealed part: the server can't
 * change it, so it can't pass an old version off as new (see `accept`).
 * Unset on items saved before versions existed.
 */
type Item = { seq: number; name: string; value: unknown; v?: number }
type Sealed = { name: string; value: unknown; v?: number }

/**
 * Whether an item without a version may replace one that has one. True
 * while app versions that don't write `v` may still be in use (the iOS app
 * included); once they're gone, false closes rollbacks to those as well.
 */
export const ACCEPT_UNVERSIONED = true
/** 'message/<chat>/' for messages, or the first part of any other name. */
const groupOf = (name: string) =>
  `${name.split('/', name.startsWith('message/') ? 2 : 1).join('/')}/`

type Change = { key: string; seq: number; body: string }

const CACHED_KEYS = 'vault/keys'
const UNWRITTEN_KEYS = 'vault/unwritten'
const UNREMOVED_BLOBS = 'vault/unremoved'
/** Images kept in memory once opened, newest last. */
const BLOBS_CACHED = 40
/** Most items the server takes at once. */
const WRITE_ITEMS = 100

type Written = {
  saved: { key: string; seq: number }[]
  conflicts: { key: string; seq: number; body: string | null }[]
}

export class Vault {
  private items = new Map<string, Item>()
  /** The same items by group, so listing one chat doesn't scan them all. */
  private groups = new Map<string, Map<string, Item>>()
  private seq = 0
  /** Replaced here, but not on the server yet. */
  private unwritten = new Set<string>()
  /** Images erased here, but not on the server yet. */
  private unremoved = new Set<string>()
  private blobs = new Map<string, Uint8Array>()

  constructor(
    private readonly keys: VaultKeys,
    private readonly store: LocalStore,
    private readonly anonymous: Anonymous
  ) {}

  /** Loads what this browser already has. */
  async load() {
    for (const key of (await this.store.get<string[]>(CACHED_KEYS)) ?? []) {
      const item = await this.store.get<Item>(`vault/item/${key}`)
      if (item) this.index(key, item)
    }
    this.seq = (await this.store.get<number>('vault/seq')) ?? 0
    this.unwritten = new Set(await this.store.get<string[]>(UNWRITTEN_KEYS))
    this.unremoved = new Set(await this.store.get<string[]>(UNREMOVED_BLOBS))
  }

  private index(key: string, item: Item) {
    this.items.set(key, item)
    const group = groupOf(item.name)
    if (!this.groups.has(group)) this.groups.set(group, new Map())
    this.groups.get(group)!.set(key, item)
  }

  get id() {
    return { id: this.keys.id, token: this.keys.token }
  }

  private key(name: string) {
    return toB64(hmacSha256(this.keys.key, utf8(name)))
  }

  get<T>(name: string) {
    return (this.items.get(this.key(name))?.value as T | undefined) ?? null
  }

  /** Every item in a group: 'chat/', or 'message/<chat>/'. */
  list<T>(group: string): T[] {
    return [...(this.groups.get(group)?.values() ?? [])].map((item) => item.value as T)
  }

  /** Fetches what other browsers changed. Returns whether anything did. */
  async sync() {
    await this.writeReplaced()
    await this.removeBlobsNow()
    let changed = false
    for (let more = true; more;) {
      const page = await this.anonymous<{ items: Change[]; more: boolean }>('vault/read', {
        ...this.id,
        after: this.seq,
      })
      for (const change of page.items) {
        changed = (await this.accept(change)) || changed
        this.seq = Math.max(this.seq, change.seq)
      }
      more = page.more
    }
    await this.saveIndex()
    await this.store.put('vault/seq', this.seq)
    return changed
  }

  /**
   * Never goes back to an older version, whatever the server sends: not to
   * an older `seq`, and not to an old sealed copy sent again under a new
   * `seq` (which could bring back a deleted chat or undo a block).
   */
  private async accept(change: Change) {
    const current = this.items.get(change.key)
    if ((current?.seq ?? 0) >= change.seq) return false
    let opened: Sealed
    try {
      opened = await openItem<Sealed>(this.keys.key, change.key, change.body)
    } catch {
      return false // not something we wrote
    }
    if (current?.v !== undefined) {
      if (opened.v === undefined ? !ACCEPT_UNVERSIONED : opened.v <= current.v) {
        console.warn('Ignoring an older copy of a saved item')
        // Keep ours, but write over theirs next time: build on their `seq`.
        await this.save(change.key, { ...current, seq: change.seq })
        return false
      }
    }
    await this.save(change.key, { seq: change.seq, ...opened })
    return true
  }

  /** The version a write of this item gets: one past the last one saved. */
  private nextVersion(key: string) {
    return (this.items.get(key)?.v ?? 0) + 1
  }

  private async save(key: string, item: Item) {
    this.index(key, item)
    await this.store.put(`vault/item/${key}`, item)
  }

  private saveIndex() {
    return this.store.put(CACHED_KEYS, [...this.items.keys()])
  }

  /**
   * Overwrites existing items: here at once, also offline, and on the server
   * as soon as it can be reached. If another browser changed one meanwhile,
   * theirs wins.
   */
  async replace(changes: { name: string; value: unknown }[]) {
    if (!changes.length) return
    for (const { name } of changes) this.unwritten.add(this.key(name))
    await this.saveUnwritten()
    for (const { name, value } of changes) {
      const key = this.key(name)
      const { seq, v } = this.items.get(key)!
      // `v` stays the last saved one until the server takes this write.
      await this.save(key, { seq, name, value, ...(v !== undefined && { v }) })
    }
    try {
      await this.writeReplaced()
    } catch {
      // Goes out with the next sync.
    }
  }

  private saveUnwritten() {
    return this.store.put(UNWRITTEN_KEYS, [...this.unwritten])
  }

  private async writeReplaced() {
    while (this.unwritten.size) {
      const keys = [...this.unwritten].slice(0, WRITE_ITEMS)
      const items: { key: string; base: number; body: string }[] = []
      const versions = new Map<string, number>()
      for (const key of keys) {
        const { seq, name, value } = this.items.get(key)!
        const v = this.nextVersion(key)
        versions.set(key, v)
        items.push({ key, base: seq, body: await sealItem(this.keys.key, key, { name, value, v }) })
      }
      const { saved, conflicts } = await this.anonymous<Written>('vault/write', {
        ...this.id,
        items,
      })
      for (const { key, seq } of saved) {
        await this.save(key, { ...this.items.get(key)!, seq, v: versions.get(key) })
      }
      for (const { key, seq, body } of conflicts) if (body) await this.accept({ key, seq, body })
      for (const key of keys) this.unwritten.delete(key)
      await this.saveUnwritten()
    }
  }

  /**
   * Changes one item. If another browser changed it meanwhile, `change` runs
   * again on their version, so it must build on what it's given. Returning
   * the same value writes nothing.
   */
  async update<T>(name: string, change: (current: T | null) => T): Promise<T> {
    const key = this.key(name)
    for (let attempt = 0; attempt < 10; attempt++) {
      const current = this.items.get(key)
      const value = change((current?.value as T | undefined) ?? null)
      if (current && value === current.value) return value
      const v = this.nextVersion(key)
      const body = await sealItem(this.keys.key, key, { name, value, v })
      const { saved, conflicts } = await this.anonymous<Written>('vault/write', {
        ...this.id,
        items: [{ key, base: current?.seq ?? 0, body }],
      })
      if (saved.length) {
        await this.save(key, { seq: saved[0].seq, name, value, v })
        if (!current) await this.saveIndex()
        return value
      }
      const [theirs] = conflicts
      const accepted = theirs.body && (await this.accept({ ...theirs, body: theirs.body }))
      // Refused as an older copy: ours stands, on top of their `seq`. Try again.
      if (!accepted && this.items.get(key)?.seq !== theirs.seq) {
        throw new Error("Your chats couldn't be saved")
      }
    }
    throw new Error('Your chats are changing in another window. Try again.')
  }

  /* ---------------------------------- Images --------------------------------- */

  /**
   * Images are kept apart from items: `sync` never fetches them, so each
   * browser only downloads the ones it shows. Every browser that saves the
   * same image writes the same name, and the first one wins.
   */
  async putBlob(name: string, bytes: Uint8Array, { cache = true } = {}) {
    const key = this.key(name)
    const body = toB64(await sealVaultBlob(this.keys.key, key, bytes))
    await this.anonymous('vault/blob/put', { ...this.id, key, body })
    if (cache) this.cache(key, bytes)
  }

  /**
   * Null if it isn't there (never saved, or erased). Video parts pass
   * `cache: false`: forty of them would hold 160 MB in memory.
   */
  async getBlob(name: string, { cache = true } = {}) {
    const key = this.key(name)
    const cached = this.blobs.get(key)
    if (cached) return this.cache(key, cached)
    const { body } = await this.anonymous<{ body: string | null }>('vault/blob/get', {
      ...this.id,
      key,
    })
    if (!body) return null
    const bytes = await openVaultBlob(this.keys.key, key, fromB64(body))
    return cache ? this.cache(key, bytes) : bytes
  }

  private cache(key: string, bytes: Uint8Array) {
    this.blobs.delete(key)
    this.blobs.set(key, bytes)
    for (const oldest of this.blobs.keys()) {
      if (this.blobs.size <= BLOBS_CACHED) break
      this.blobs.delete(oldest)
    }
    return bytes
  }

  /** Erases images here at once, and on the server as soon as it can be reached. */
  async removeBlobs(names: string[]) {
    if (!names.length) return
    for (const name of names) {
      const key = this.key(name)
      this.blobs.delete(key)
      this.unremoved.add(key)
    }
    await this.store.put(UNREMOVED_BLOBS, [...this.unremoved])
    try {
      await this.removeBlobsNow()
    } catch {
      // Goes out with the next sync.
    }
  }

  private async removeBlobsNow() {
    while (this.unremoved.size) {
      const keys = [...this.unremoved].slice(0, WRITE_ITEMS)
      await this.anonymous('vault/blob/remove', { ...this.id, keys })
      for (const key of keys) this.unremoved.delete(key)
      await this.store.put(UNREMOVED_BLOBS, [...this.unremoved])
    }
  }
}
