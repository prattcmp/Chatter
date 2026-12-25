/**
 * What the Calendar tab keeps on this device, so it opens offline: a small
 * key/value store in IndexedDB (localStorage would be too small for years of
 * events). If storage is full or unavailable, the app works from memory.
 */
const DATABASE = 'chatter-calendar'
const STORE = 'kept'

let opened: Promise<IDBDatabase> | null = null

function open() {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  opened.catch(() => (opened = null))
  return opened
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>) {
  const database = await open()
  return new Promise<T>((resolve, reject) => {
    const transaction = database.transaction(STORE, mode)
    const request = work(transaction.objectStore(STORE))
    transaction.oncomplete = () => resolve(request.result)
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
}

export async function getItem<T>(key: string, fallback: T): Promise<T> {
  try {
    const value = await run('readonly', (store) => store.get(key))
    return value === undefined ? fallback : (JSON.parse(value) as T)
  } catch {
    return fallback
  }
}

export async function setItem(key: string, value: unknown) {
  // As text: reactive objects can't be stored as they are.
  const text = JSON.stringify(value)
  await run('readwrite', (store) => store.put(text, key)).catch(() => undefined)
}

export async function clearItems() {
  await run('readwrite', (store) => store.clear()).catch(() => undefined)
}
