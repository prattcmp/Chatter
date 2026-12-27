/**
 * This browser's (or app's) own copy of a person's Private mail, in
 * IndexedDB: the vault's items (shared/mail/vault/log_store.ts) and the
 * messages that were opened or searched here. All of it sealed, with the
 * vault's own key. It goes when they sign out.
 *
 * Only one tab writes the items: they'd undo each other's writing. The others
 * read what's there when they open, and hear the rest from the server. When
 * that tab closes, another takes over.
 */
import type { Row, VaultStore } from '@shared/mail/vault/vault'
import { type Log, LogStore } from '@shared/mail/vault/log_store'
import type { MailVaultKeys } from '@shared/mail/vault/seal'

const DB_NAME = 'chatter-private-mail'
const LOCK = 'chatter-private-mail'

let database: Promise<IDBDatabase> | null = null

function open() {
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('log', { autoIncrement: true })
      db.createObjectStore('blobs')
      db.createObjectStore('about')
    }
    request.onsuccess = () => {
      const db = request.result
      const gone = () => {
        if (database === opening) database = null
      }
      // Signed out in another tab, or iOS dropped it: the next call opens it anew.
      db.onversionchange = () => (gone(), db.close())
      db.onclose = gone
      resolve(db)
    }
    request.onerror = () => reject(request.error)
  })
  opening.catch(() => (database = null))
  return opening
}

type Name = 'log' | 'blobs' | 'about'

async function run<T>(
  mode: IDBTransactionMode,
  work: (store: (name: Name) => IDBObjectStore) => IDBRequest<T> | void
) {
  const db = await (database ??= open())
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(['log', 'blobs', 'about'], mode)
    const request = work((name) => tx.objectStore(name))
    tx.oncomplete = () => resolve(request?.result as T)
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('Storage stopped'))
  })
}

const log: Log = {
  read: () => run<Uint8Array[]>('readonly', (store) => store('log').getAll()),
  add: (piece) => run('readwrite', (store) => void store('log').add(piece)),
  replace: (pieces) =>
    run('readwrite', (store) => {
      store('log').clear()
      for (const piece of pieces) store('log').add(piece)
    }),
}

const blobs = {
  blob: async (id: string) =>
    (await run<Uint8Array | undefined>('readonly', (store) => store('blobs').get(id))) ?? null,
  // A full disk only means that it's fetched again.
  keepBlob: (id: string, sealed: Uint8Array) =>
    run<void>('readwrite', (store) => void store('blobs').put(sealed, id)).catch(() => undefined),
  dropBlobs: (ids: string[]) =>
    run<void>('readwrite', (store) => ids.forEach((id) => store('blobs').delete(id))),
}

export class PageStore implements VaultStore {
  readonly blob = blobs.blob
  readonly keepBlob = blobs.keepBlob
  readonly dropBlobs = blobs.dropBlobs
  private readonly kept: LogStore
  private writes = false

  private constructor(keys: MailVaultKeys) {
    this.kept = new LogStore(keys, log)
  }

  /** Another person's copy, or one from before their keys were reset, goes. */
  static async open(keys: MailVaultKeys) {
    const store = new PageStore(keys)
    const whose = await run<string | undefined>('readonly', (of) => of('about').get('vault'))
    if (whose !== keys.id) {
      await run('readwrite', (of) => {
        of('log').clear()
        of('blobs').clear()
        of('about').put(keys.id, 'vault')
      })
    }
    void navigator.storage?.persist?.().catch(() => undefined)
    return store
  }

  /** Becomes the tab that writes, now or once no other one is. `takeOver` then gives it all there is. */
  async write(takeOver: () => Promise<void>) {
    const { locks } = navigator
    // Held until the tab closes.
    const forGood = () => new Promise<never>(() => undefined)
    if (!locks) return void (this.writes = true)
    await new Promise<void>((resolve) => {
      void locks.request(LOCK, { ifAvailable: true }, (lock) => {
        this.writes = lock !== null
        resolve()
        return lock ? forGood() : undefined
      })
    })
    if (this.writes) return
    void locks.request(LOCK, () => {
      this.writes = true
      void takeOver()
      return forGood()
    })
  }

  load = () => this.kept.load()

  async save(rows: Row[], seq: number, syncedAt: number, whole = false) {
    if (this.writes) await this.kept.save(rows, seq, syncedAt, whole)
  }

  /** Drops the messages kept here that nothing names any more (`live`: ids). */
  async tidy(live: ReadonlySet<string>) {
    const ids = await run<IDBValidKey[]>('readonly', (store) => store('blobs').getAllKeys())
    const old = (ids as string[]).filter((id) => !live.has(id))
    if (old.length) await this.dropBlobs(old)
  }
}

/** Signing out: nothing of it stays. */
export async function deletePageStore() {
  const db = await database?.catch(() => null)
  db?.close()
  database = null
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(DB_NAME)
    request.onsuccess = request.onerror = request.onblocked = () => resolve()
  })
}
