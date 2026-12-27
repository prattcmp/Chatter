/**
 * Search on the device, for the phone app: it keeps a searchable copy of
 * your mail (lib/search_index.ts) and searches that, as you type and
 * offline. The website searches on the server, unless the server can't read
 * the mail (lib/sealed.ts): then every device searches its own copy.
 *
 * The copy is taken in once (in pages, while you use the app) and then
 * kept up to date whenever the app checks for mail. Until it's complete,
 * search asks the server, or, with no connection, searches what's there.
 * It belongs to one server and one user, and is emptied on signing out.
 * Settings → Search on this device shows it and can turn it off.
 */
import { computed, reactive, watch } from 'vue'
import { api, API_ORIGIN, OfflineError } from '~/mail/lib/http'
import { appState, leftOutOfInbox } from '~/mail/lib/app_state'
import { platform } from '~/mail/lib/platform'
import type { ListFilter, MessageSummary } from '~/mail/lib/mail'
import type { Address } from '@shared/mail/addresses'
import { encryption, mailLock } from '~/mail/lib/encryption_state'
import { inPrivate, privateMail } from '~/mail/lib/private_mail'
import { serverMail } from '~/mail/lib/sources'
import { openWithText } from '~/mail/lib/sealed'
import { SEARCH_TEXT_LIMIT } from '@shared/mail/search_terms'
import {
  SearchIndex,
  type AccountScope,
  type FeedPage,
  type IndexState,
  type Keep,
} from '~/mail/lib/search_index'

const OFF_KEY = 'chatter.mail.localSearch.off'
const PAGE_SIZE = 50
/** A sync that isn't asked for runs at most this often. */
const SYNC_EVERY_MS = 30_000

/** Where this copy of the app could search on the device. */
const canKeepCopy = typeof indexedDB !== 'undefined'
export const localSearchOffered = computed(
  () => canKeepCopy && (platform !== 'web' || Boolean(encryption.keyId))
)

function readOff() {
  try {
    return localStorage.getItem(OFF_KEY) === '1'
  } catch {
    return false
  }
}

export const localSearch = reactive({
  enabled: localSearchOffered.value && !readOff(),
  state: null as IndexState | null,
  syncing: false,
  error: null as string | null,
})

watch(localSearchOffered, (offered) => (localSearch.enabled = offered && !readOff()), {
  flush: 'sync',
})

const index = canKeepCopy ? new SearchIndex(indexedDB) : null
let opened: Promise<IndexState | null> | null = null
let openedFor = ''

function owner() {
  const user = appState.user
  return user ? `${API_ORIGIN}|${user.id}` : null
}

/** The copy for whoever is signed in now (null if off or nobody is). */
async function ready(): Promise<SearchIndex | null> {
  if (!index || !localSearch.enabled) return null
  const who = owner()
  if (!who) return null
  if (!opened || openedFor !== who) {
    openedFor = who
    opened = index.open(who).catch((error) => {
      localSearch.error = (error as Error).message
      return null
    })
    // Asks the system not to clear it to free space.
    void navigator.storage?.persist?.().catch(() => undefined)
  }
  localSearch.state = await opened
  return localSearch.state ? index : null
}

const changeListeners = new Set<() => void>()
/** Called when a sync changed the copy (so a search on screen can run again). */
export function onLocalSearchChanged(listener: () => void) {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

let running: Promise<void> | null = null
let lastSync = 0

/**
 * Brings the copy up to date (at most every 30 seconds unless `force`).
 * One window at a time (Web Locks), since they share it.
 */
export function syncLocalSearch(force = false): Promise<void> {
  void indexPrivate()
  if (running) return running
  if (!force && Date.now() - lastSync < SYNC_EVERY_MS) return Promise.resolve()
  running = (async () => {
    const search = await ready()
    // Nothing to read until this device's keys are unlocked, or from a server that has no mail.
    if (!search || !['off', 'ready'].includes(mailLock.value) || !serverMail.keeps) return
    lastSync = Date.now()
    localSearch.syncing = true
    try {
      const work = () =>
        search.sync(
          async (cursor) => {
            const page = await api.get<FeedPage>(
              `/api/mail/search/changes${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`
            )
            const texts = await openWithText(page.messages as Parameters<typeof openWithText>[0])
            return {
              ...page,
              messages: texts.map((message) => ({
                ...message,
                text: (message.text ?? '').slice(0, SEARCH_TEXT_LIMIT),
              })) as unknown as FeedPage['messages'],
            }
          },
          () => api.get<{ ids: number[] }>('/api/mail/search/ids').then((r) => r.ids),
          (state) => (localSearch.state = state)
        )
      const { changed } =
        typeof navigator.locks?.request === 'function'
          ? await navigator.locks.request('chatter-mail-search-sync', work)
          : await work()
      localSearch.error = null
      if (changed) people = null
      if (changed) changeListeners.forEach((fn) => fn())
    } catch (error) {
      // Offline or the server is busy: the copy stays as it was.
      if (!(error instanceof OfflineError)) localSearch.error = (error as Error).message
    } finally {
      localSearch.syncing = false
      localSearch.state = search.current
    }
  })().finally(() => (running = null))
  return running
}

type Results = { messages: MessageSummary[]; page: number; hasMore: boolean; total: number }

let cached: { key: string; ids: number[] } | null = null

/**
 * Searches the copy on the device, a page at a time, the same shape as the
 * server's list. Null when the copy can't answer: it's off, not taken in
 * yet (unless `partial`), or the query is only filters.
 */
export async function searchLocally(
  folder: string,
  query: string,
  filter: ListFilter | null,
  page: number,
  partial = false,
  accounts: AccountScope = {},
  keep: { key: string; only: Keep } | null = null
): Promise<Results | null> {
  const search = await ready()
  if (!search || (!search.current?.complete && !partial)) return null
  const key = JSON.stringify([folder, query, filter, accounts, keep?.key])
  if (page === 1 || cached?.key !== key) {
    const ids = await search.search(folder, query, filter, accounts, keep?.only)
    if (!ids) return null
    cached = { key, ids }
  }
  const ids = cached.ids
  const slice = ids.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
  const messages = (await search.summaries(slice)) as MessageSummary[]
  return { messages, page, hasMore: page * PAGE_SIZE < ids.length, total: ids.length }
}

/**
 * A search of mail the server can't read, wherever the server's own list
 * would look: a folder, a label's messages, a folder of your own. Until the
 * copy is complete, it's a search of what's there so far.
 */
export async function searchHere(
  folder: string,
  query: string,
  page: number,
  where: {
    filter?: ListFilter | null
    label?: number | null
    customFolder?: number | null
    account?: number
  }
): Promise<Results> {
  if (!localSearch.enabled) {
    throw new Error(
      'Your mail is encrypted, so search needs “Search on this device” in Settings → Email.'
    )
  }
  const { label, customFolder, account } = where
  const only: Keep = (summary) =>
    (!label || (summary.labelIds as number[] | undefined)?.includes(label) === true) &&
    (!customFolder || summary.customFolderId === customFolder)
  const scope: AccountScope = account
    ? { only: account }
    : folder === 'inbox'
      ? { except: leftOutOfInbox() }
      : {}
  const found = await searchLocally(
    folder,
    query,
    where.filter ?? null,
    page,
    true,
    scope,
    label || customFolder ? { key: `${label}/${customFolder}`, only } : null
  )
  return found ?? { messages: [], page, hasMore: false, total: 0 }
}

/* ------------------------------- Private mail ------------------------------- */

/**
 * The words of Private mail, for searching it: from this device's own copy, so
 * always, whatever is chosen for other mail. Older messages are fetched from
 * the vault for it once, a few at a time.
 */
const PRIVATE_NAME = 'chatter-private-mail-search'
const own = canKeepCopy ? new SearchIndex(indexedDB, PRIVATE_NAME) : null
let ownOpened: { vault: string; done: Promise<unknown> } | null = null
let indexing: Promise<void> | null = null

async function ownIndex() {
  const { here } = privateMail
  if (!own || !here) return null
  if (ownOpened?.vault !== here.keys.id) {
    ownOpened = { vault: here.keys.id, done: own.open(here.keys.id) }
  }
  await ownOpened.done
  return own
}

export function indexPrivate() {
  indexing ??= (async () => {
    const search = await ownIndex()
    if (!search) return
    const work = () =>
      search.sync(
        (cursor) => inPrivate((here) => here.mail.changes(cursor)) as Promise<FeedPage>,
        () => inPrivate((here) => here.mail.ids())
      )
    const { changed } = navigator.locks
      ? await navigator.locks.request(PRIVATE_NAME, work)
      : await work()
    if (changed) changeListeners.forEach((fn) => fn())
  })()
    // Offline: what's here so far is found.
    .catch(() => undefined)
    .finally(() => (indexing = null))
  return indexing
}
watch(
  () => privateMail.version,
  () => {
    clearTimeout(indexSoon)
    indexSoon = setTimeout(() => void indexPrivate(), 1500)
  }
)
let indexSoon: ReturnType<typeof setTimeout> | undefined

let ownResults: { key: string; ids: number[] } | null = null

/**
 * A search of Private mail, a page at a time, wherever its list would look.
 * Null: it can't tell yet, and the list itself looks through what lists show.
 */
export async function searchPrivate(
  folder: string,
  query: string,
  page: number,
  where: {
    filter?: ListFilter | null
    label?: number | null
    customFolder?: number | null
    account?: number
  }
): Promise<Results | null> {
  const search = await ownIndex().catch(() => null)
  if (!search?.current?.complete) return null
  const { filter = null, label, customFolder, account } = where
  const key = JSON.stringify([folder, query, where, privateMail.version])
  if (page === 1 || ownResults?.key !== key) {
    const keep: Keep = (summary) =>
      (!label || (summary.labelIds as number[]).includes(label)) &&
      (!customFolder || summary.customFolderId === customFolder)
    const scope: AccountScope = account
      ? { only: account }
      : folder === 'inbox'
        ? { except: leftOutOfInbox() }
        : {}
    const ids = await search.search(
      folder,
      query,
      filter,
      scope,
      label || customFolder ? keep : null
    )
    if (!ids) return null
    ownResults = { key, ids }
  }
  const { ids } = ownResults
  const slice = ids.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
  // As they are now, not as they were when they were indexed.
  const messages = await inPrivate(({ mail }) =>
    slice.flatMap((id) => {
      try {
        return mail.shown.item(mail.find(id))
      } catch {
        return []
      }
    })
  )
  return { messages, page, hasMore: page * PAGE_SIZE < ids.length, total: ids.length }
}

async function clearPrivate() {
  ownResults = null
  await indexing
  own?.close()
  ownOpened = null
  await deleted(PRIVATE_NAME)
}

let people: Promise<Address[]> | null = null

/** People in the copy whose name or address has what's being typed. */
export async function suggestPeople(typed: string): Promise<Address[]> {
  const search = await ready()
  if (!search) return []
  people ??= search.people().catch(() => {
    people = null
    return []
  })
  const text = typed.trim().toLowerCase()
  const found = await people
  return found
    .filter((p) => p.address.includes(text) || p.name.toLowerCase().includes(text))
    .slice(0, 8)
}

/** Forgets the last search's results (a change was made). */
export function forgetLocalResults() {
  cached = null
}

/** Shows a change to one message in the copy at once (the server already has it). */
export async function patchLocally(summary: MessageSummary) {
  const search = await ready()
  if (!search) return
  // Only what the list shows (a whole message can be passed in).
  const { id, folder, from, to, subject, snippet, isRead, isStarred, hasAttachments, date } =
    summary
  try {
    await search.patch({
      id,
      folder,
      from,
      to,
      subject,
      snippet,
      isRead,
      isStarred,
      hasAttachments,
      date,
    })
    cached = null
  } catch {
    // The next sync brings it.
  }
}

/** Deletes the copy from the device (signing out, turning it off, starting again). */
export async function clearLocalSearch() {
  cached = null
  people = null
  if (!index) return
  await running?.catch(() => undefined)
  await opened?.catch(() => undefined)
  index.close()
  opened = null
  openedFor = ''
  localSearch.state = null
  await deleted(SearchIndex.DEFAULT_NAME)
}

const deleted = (name: string) =>
  new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(name)
    request.onsuccess = request.onerror = request.onblocked = () => resolve()
  })

/** Signing out: both go. */
export async function forgetSearch() {
  await clearLocalSearch()
  await clearPrivate().catch(() => undefined)
}

/** Turns search on the device on (and fills the copy) or off (and empties it). */
export async function setLocalSearch(on: boolean) {
  try {
    if (on) localStorage.removeItem(OFF_KEY)
    else localStorage.setItem(OFF_KEY, '1')
  } catch {
    // Not remembered past this launch.
  }
  if (!on) {
    await clearLocalSearch()
    localSearch.enabled = false
    return
  }
  localSearch.enabled = true
  await syncLocalSearch(true)
}

/** Starts the copy again from nothing. */
export async function rebuildLocalSearch() {
  await clearLocalSearch()
  await syncLocalSearch(true)
}
