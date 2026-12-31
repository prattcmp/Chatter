/**
 * Local key storage (IndexedDB), encrypted at rest.
 *
 * Each user gets a random AES-256-GCM "storage key" created as a
 * *non-extractable* WebCrypto key: scripts can use it but never read its
 * bytes, so a copy of the IndexedDB files alone (or a backup of the
 * browser profile without the key) isn't enough to read anything. Every
 * record (ratchet state, device keys, decrypted messages) is sealed with it.
 *
 * With a PIN on (iOS app only), the key is in the iPhone's Keychain instead,
 * encrypted with the PIN, and `PIN_MARKER` takes its place here. Until the
 * PIN is entered the store is `locked`: nothing can be read or written.
 */
import { hasSecureStore, pinLock } from '../secure_store'
import { fromUtf8, randomBytes, utf8 } from '@shared/e2ee/bytes'
import { aesGcmDecryptWithKey, aesGcmEncryptWithKey } from '@shared/e2ee/primitives'
import { fromStorable, toStorable } from '@shared/e2ee/storable'

const DB_NAME = 'chatter-e2ee'
const STORE = 'kv'
const PIN_MARKER = 'pin'

/**
 * How long one read or write may take. It takes milliseconds; one that
 * hasn't finished by now never will (a dead connection, see below), and it
 * would hold up everything queued behind the account's lock.
 */
const TIMEOUT_MS = 15_000
/** For the few that go through every record (re-sealing for a PIN). */
const BULK_TIMEOUT_MS = 120_000

/**
 * This device's storage failed, which says nothing about what's in it: worth
 * another try, never a reason to delete anything or to doubt a password.
 */
export class StorageError extends Error {
  constructor(cause?: unknown, message?: string) {
    const full = (cause as { name?: string } | null)?.name === 'QuotaExceededError'
    super(
      message ??
        (full
          ? 'This device is out of storage. Free up some space, then try again.'
          : "This device's storage isn't working right now. Try again."),
      { cause }
    )
  }
}

export class StorageTimeoutError extends StorageError {
  constructor() {
    super(undefined, "This device's storage isn't responding. Try again.")
  }
}

let dbPromise: Promise<IDBDatabase> | null = null

function openDb() {
  if (dbPromise) return dbPromise
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    const timer = setTimeout(() => {
      if (dbPromise === opening) dbPromise = null
      reject(new StorageTimeoutError())
    }, TIMEOUT_MS)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => {
      clearTimeout(timer)
      const db = request.result
      // Given up on (timed out, or dropped meanwhile): the next call has its own.
      if (dbPromise !== opening) return db.close()
      // Closed under us (iOS can drop it while the app is in the background):
      // the next call opens a new one.
      db.onclose = () => {
        if (dbPromise === opening) dbPromise = null
      }
      resolve(db)
    }
    request.onerror = () => {
      clearTimeout(timer)
      if (dbPromise === opening) dbPromise = null
      reject(new StorageError(request.error))
    }
  })
  dbPromise = opening
  return opening
}

/**
 * Drops the connection, so the next call opens a new one. For when it
 * stopped answering without an error: after the app was suspended, WebKit
 * can keep a dead connection whose requests never finish.
 */
export function reconnectKeystore() {
  const stale = dbPromise
  dbPromise = null
  stale?.then((db) => db.close()).catch(() => undefined)
}

function run<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
  timeoutMs = TIMEOUT_MS
) {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        let tx: IDBTransaction
        try {
          tx = db.transaction(STORE, mode)
        } catch (error) {
          // The connection is closing or gone: the next call reconnects.
          reconnectKeystore()
          throw new StorageError(error)
        }
        const timer = setTimeout(() => {
          // Aborted, so it can't land later behind the next caller's back.
          try {
            tx.abort()
          } catch {
            // Already finished or finishing.
          }
          reconnectKeystore()
          reject(new StorageTimeoutError())
        }, timeoutMs)
        let request: IDBRequest<T>
        try {
          request = work(tx.objectStore(STORE))
        } catch (error) {
          // Refused at once, e.g. a key this device can't store right now.
          clearTimeout(timer)
          try {
            tx.abort()
          } catch {
            // Already over.
          }
          throw new StorageError(error)
        }
        tx.oncomplete = () => {
          clearTimeout(timer)
          resolve(request.result)
        }
        tx.onerror = (event) => {
          clearTimeout(timer)
          reject(new StorageError(tx.error ?? (event.target as IDBRequest).error))
        }
        tx.onabort = () => {
          clearTimeout(timer)
          reject(tx.error ? new StorageError(tx.error) : new StorageTimeoutError())
        }
      })
  )
}

const rawGet = <T>(key: string) => run<T | undefined>('readonly', (s) => s.get(key))
const rawPut = (key: string, value: unknown) => run('readwrite', (s) => s.put(value, key))

type Sealed = { iv: Uint8Array; ct: Uint8Array }

const newKey = () =>
  crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])

const importKey = (base64: string) =>
  crypto.subtle.importKey(
    'raw',
    Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)),
    'AES-GCM',
    false,
    ['encrypt', 'decrypt']
  )

async function seal(key: CryptoKey, data: Uint8Array): Promise<Sealed> {
  const iv = randomBytes(12)
  return { iv, ct: await aesGcmEncryptWithKey(key, iv, data) }
}

const everythingOf = (userId: number) => IDBKeyRange.bound(`u${userId}/`, `u${userId}/\uffff`)

export class WrongPinError extends Error {
  constructor(readonly triesLeft: number) {
    super(
      triesLeft
        ? `Wrong PIN. ${triesLeft} ${triesLeft === 1 ? 'try' : 'tries'} left.`
        : 'Too many wrong PINs. Unlock your messages another way.'
    )
  }
}

export class Keystore {
  private constructor(
    readonly userId: number,
    /** Null while locked with a PIN. */
    private key: CryptoKey | null,
    private pin: boolean
  ) {}

  /** Opens (creating if needed) the store for `userId`. */
  static async open(userId: number) {
    const keyName = `u${userId}/storage-key`
    let key = await rawGet<CryptoKey | typeof PIN_MARKER>(keyName)
    if (key === PIN_MARKER) {
      const store = new Keystore(userId, null, true)
      await store.resume()
      return store
    }
    if (!key) {
      key = await newKey()
      // There, but not readable: it may be again later. This one replaces it
      // only with new records (`startOver`), as the old ones need the old key.
      const there = await run('readonly', (s) => s.getAllKeys(everythingOf(userId)))
      if (!there.includes(keyName)) await rawPut(keyName, key)
    }
    return new Keystore(userId, key, false)
  }

  /** Opens the store only if this device has one already (it never makes one). */
  static async openExisting(userId: number) {
    return (await rawGet(`u${userId}/storage-key`)) ? Keystore.open(userId) : null
  }

  /* ---------------------------------- PIN ---------------------------------- */

  get locked() {
    return !this.key
  }

  get hasPin() {
    return this.pin
  }

  /** Unlocked moments ago (a page reload): continue without asking. */
  private async resume() {
    if (!hasSecureStore()) return
    try {
      const { exists, key } = await pinLock(this.userId).current()
      if (key) this.key = await importKey(key)
      // The key is gone for good (e.g. this is another iPhone, restored from a backup).
      else if (!exists) await this.reset()
    } catch {
      // The Keychain didn't answer. Stay locked: nothing is lost.
    }
  }

  async unlock(pin: string) {
    const { key, triesLeft } = await pinLock(this.userId).unlock(pin)
    if (key) {
      this.key = await importKey(key)
      return
    }
    if (!triesLeft) await this.reset()
    throw new WrongPinError(triesLeft)
  }

  /** Callers must hold the account's lock: nothing may be written meanwhile. */
  async setPin(pin: string) {
    const { key } = await pinLock(this.userId).create(pin)
    await this.sealAgain(await importKey(key), true)
  }

  async changePin(current: string, pin: string) {
    const { key, triesLeft } = await pinLock(this.userId).change(current, pin)
    if (!key) await this.wrongPin(triesLeft)
  }

  /** Callers must hold the account's lock, as for `setPin`. */
  async removePin(current: string) {
    const { key, triesLeft } = await pinLock(this.userId).unlock(current)
    if (!key) return this.wrongPin(triesLeft)
    await this.sealAgain(await newKey(), false)
    await pinLock(this.userId).remove()
  }

  /** Out of tries while unlocked: the PIN's key is gone, so start over. */
  private async wrongPin(triesLeft: number): Promise<never> {
    if (!triesLeft) await this.reset()
    throw new WrongPinError(triesLeft)
  }

  /**
   * Moves every record to another key, in one transaction: if anything goes
   * wrong before it, the old key and records are still in place.
   */
  private async sealAgain(key: CryptoKey, pin: boolean) {
    const keyName = this.name('storage-key')
    const range = everythingOf(this.userId)
    const names = await run('readonly', (s) => s.getAllKeys(range), BULK_TIMEOUT_MS)
    const values = await run<(Sealed | unknown)[]>(
      'readonly',
      (s) => s.getAll(range),
      BULK_TIMEOUT_MS
    )
    const moved: [IDBValidKey, Sealed][] = []
    for (const [i, name] of names.entries()) {
      if (name === keyName) continue
      const { iv, ct } = values[i] as Sealed
      moved.push([name, await seal(key, await aesGcmDecryptWithKey(this.requireKey(), iv, ct))])
    }
    await run(
      'readwrite',
      (s) => {
        for (const [name, value] of moved) s.put(value, name)
        return s.put(pin ? PIN_MARKER : key, keyName)
      },
      BULK_TIMEOUT_MS
    )
    this.key = key
    this.pin = pin
  }

  /** Forgets the local data and the PIN, and starts over with a new key. */
  async reset() {
    const key = await newKey()
    await run(
      'readwrite',
      (s) => {
        s.delete(everythingOf(this.userId))
        return s.put(key, this.name('storage-key'))
      },
      BULK_TIMEOUT_MS
    )
    this.key = key
    this.pin = false
    if (hasSecureStore())
      await pinLock(this.userId)
        .remove()
        .catch(() => undefined)
  }

  /* -------------------------------- Records -------------------------------- */

  private requireKey() {
    if (!this.key) throw new Error('Enter your PIN first')
    return this.key
  }

  private name(key: string) {
    return `u${this.userId}/${key}`
  }

  async get<T>(key: string): Promise<T | null> {
    const sealed = await rawGet<Sealed>(this.name(key))
    if (!sealed) return null
    const plaintext = await aesGcmDecryptWithKey(this.requireKey(), sealed.iv, sealed.ct)
    return fromStorable<T>(fromUtf8(plaintext))
  }

  async put(key: string, value: unknown) {
    await rawPut(this.name(key), await seal(this.requireKey(), utf8(toStorable(value))))
  }

  /**
   * Replaces a record that's already there, without the account's lock, which
   * others can hold for as long as they wait for the server. Only for a record
   * nothing else depends on. It does nothing if the record is gone, or if the
   * key changed meanwhile (`sealAgain`): the new key couldn't open it.
   */
  async replace(key: string, value: unknown) {
    const { pin } = this
    const sealed = await seal(this.requireKey(), utf8(toStorable(value)))
    await run('readwrite', (s) => {
      const there = s.getKey(this.name(key))
      const storageKey = s.get(this.name('storage-key'))
      // Answered in order, so `there` has been by now.
      storageKey.onsuccess = () => {
        const sameKey = (storageKey.result === PIN_MARKER) === pin
        if (there.result !== undefined && sameKey) s.put(sealed, this.name(key))
      }
      return storageKey
    })
  }

  /**
   * Replaces every record for this user with one new one, in one step: if it
   * fails, what was here is still here.
   */
  async startOver(key: string, value: unknown) {
    const storageKey = this.requireKey()
    const sealed = await seal(storageKey, utf8(toStorable(value)))
    await run(
      'readwrite',
      (s) => {
        s.delete(everythingOf(this.userId))
        s.put(this.pin ? PIN_MARKER : storageKey, this.name('storage-key'))
        return s.put(sealed, this.name(key))
      },
      BULK_TIMEOUT_MS
    )
  }

  async delete(key: string) {
    await run('readwrite', (s) => s.delete(this.name(key)))
  }

  /**
   * Deletes every record for this user. The storage key itself is kept:
   * this instance keeps using it, so deleting it would leave later writes
   * sealed under a key that's gone after a reload.
   */
  async wipe() {
    const key = this.requireKey()
    await run(
      'readwrite',
      (s) => {
        s.delete(everythingOf(this.userId))
        return s.put(this.pin ? PIN_MARKER : key, this.name('storage-key'))
      },
      BULK_TIMEOUT_MS
    )
  }
}

/**
 * This browser's device id on the server. Not a secret, so it's kept outside
 * the sealed records: if those are ever lost, the old device can still be
 * revoked instead of piling up.
 */
export const lastDeviceId = {
  get: (userId: number) => rawGet<string>(`device/u${userId}`),
  set: (userId: number, id: string) => rawPut(`device/u${userId}`, id),
  forget: (userId: number) => run('readwrite', (s) => s.delete(`device/u${userId}`)),
}

/**
 * The secret the server gave this browser's device when it registered. It
 * lets the browser revoke its own device (on sign-out) without a "confirm
 * it's you", which revoking any other device needs. Kept beside the device
 * id for the same reason.
 */
export const lastDeviceToken = {
  get: (userId: number) => rawGet<string>(`device-token/u${userId}`),
  set: (userId: number, token: string) => rawPut(`device-token/u${userId}`, token),
  forget: (userId: number) => run('readwrite', (s) => s.delete(`device-token/u${userId}`)),
}
