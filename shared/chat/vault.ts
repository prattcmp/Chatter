/**
 * The state one person's browsers share: chats, keys, names and history.
 * The server stores it encrypted, under an id it can't connect to them.
 */
import { toB64, utf8 } from '../e2ee/bytes.js'
import { hmacSha256 } from '../e2ee/primitives.js'
import { type VaultKeys, openItem, sealItem } from './protocol.js'

export type Anonymous = <T>(operation: string, body: object) => Promise<T>

/** This browser's own encrypted storage. */
export type LocalStore = {
  get<T>(key: string): Promise<T | null>
  put(key: string, value: unknown): Promise<unknown>
  delete(key: string): Promise<unknown>
}

type Item = { seq: number; name: string; value: unknown }
/** 'message/<chat>/' for messages, or the first part of any other name. */
const groupOf = (name: string) =>
  `${name.split('/', name.startsWith('message/') ? 2 : 1).join('/')}/`

type Change = { key: string; seq: number; body: string }

const CACHED_KEYS = 'vault/keys'
const UNWRITTEN_KEYS = 'vault/unwritten'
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

  /** Never goes back to an older version, whatever the server sends. */
  private async accept(change: Change) {
    if ((this.items.get(change.key)?.seq ?? 0) >= change.seq) return false
    let opened: { name: string; value: unknown }
    try {
      opened = await openItem(this.keys.key, change.key, change.body)
    } catch {
      return false // not something we wrote
    }
    await this.save(change.key, { seq: change.seq, ...opened })
    return true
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
      await this.save(key, { seq: this.items.get(key)!.seq, name, value })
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
      for (const key of keys) {
        const { seq, name, value } = this.items.get(key)!
        items.push({ key, base: seq, body: await sealItem(this.keys.key, key, { name, value }) })
      }
      const { saved, conflicts } = await this.anonymous<Written>('vault/write', {
        ...this.id,
        items,
      })
      for (const { key, seq } of saved) await this.save(key, { ...this.items.get(key)!, seq })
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
      const body = await sealItem(this.keys.key, key, { name, value })
      const { saved, conflicts } = await this.anonymous<Written>('vault/write', {
        ...this.id,
        items: [{ key, base: current?.seq ?? 0, body }],
      })
      if (saved.length) {
        await this.save(key, { seq: saved[0].seq, name, value })
        if (!current) await this.saveIndex()
        return value
      }
      const [theirs] = conflicts
      if (!theirs.body || !(await this.accept({ ...theirs, body: theirs.body }))) {
        throw new Error("Your chats couldn't be saved")
      }
    }
    throw new Error('Your chats are changing in another window. Try again.')
  }
}
