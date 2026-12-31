/**
 * The main window's mail: folder counts and the open folder's messages,
 * shared by the sidebar, the list and the reading pane. Separate message
 * windows don't keep a list; they announce their changes (lib/windows.ts)
 * and every main window refreshes.
 */
import { reactive, watch } from 'vue'
import { toast } from 'vue-sonner'
import {
  accountOfList,
  customFolderOfList,
  labelOfList,
  type Folder,
  type ListFolder,
  type SystemFolder,
} from '@shared/mail/folders'
import type { FlagColor } from '@shared/mail/flags'
import {
  mail,
  type BulkAction,
  type FolderCounts,
  type ListFilter,
  type MailboxCounts,
  type MessageSummary,
} from '~/mail/lib/mail'
import { countMailOnIcon } from '~/lib/native'
import { announceChange } from '~/mail/lib/windows'
import { privateMail, syncPrivateMail } from '~/mail/lib/private_mail'
import { localMail, serverMail } from '~/mail/lib/sources'
import { appState, leftOutOfInbox } from '~/mail/lib/app_state'
import { OfflineError } from '~/mail/lib/http'
import { patchReady, readReadyMail } from '~/mail/lib/ready_mail'
import { mailKeys, mailLock } from '~/mail/lib/encryption_state'
import { shownLocked } from '~/mail/lib/sealed'
import {
  forgetLocalResults,
  onLocalSearchChanged,
  patchLocally,
  searchLocally,
  syncLocalSearch,
} from '~/mail/lib/local_search'

type Store = {
  /** The folder listed, or a label ("label-12"), or one mailbox's Inbox ("account-5"). */
  folder: ListFolder
  query: string
  filter: ListFilter | null
  /** Messages ticked for a bulk change. */
  selected: number[]
  counts: FolderCounts | null
  /** Each mailbox's own Inbox, by account id. */
  mailboxes: MailboxCounts
  messages: MessageSummary[]
  page: number
  hasMore: boolean
  loading: boolean
  failed: boolean
  syncing: boolean
  /** A reload nobody asked for (older mail coming in): the refresh button doesn't spin for it. */
  quiet: boolean
  /** Where the results shown were searched: on this device, or on the server. */
  searchedOn: 'device' | 'server' | null
}

export const store = reactive<Store>({
  folder: 'inbox',
  query: '',
  filter: null,
  selected: [],
  counts: null,
  mailboxes: {},
  messages: [],
  page: 1,
  hasMore: false,
  loading: false,
  failed: false,
  syncing: false,
  quiet: false,
  searchedOn: null,
})

/**
 * One page of a folder. A search runs on the device when the app keeps a
 * searchable copy of mail there (lib/local_search.ts), or else on the
 * server; with no connection, it searches whatever of the copy is there.
 */
async function listPage(
  folder: ListFolder,
  query: string,
  filter: ListFilter | null,
  page: number
) {
  const label = labelOfList(folder)
  if (label) {
    // A label's messages, from any folder: always the server's list.
    const result = await mail.list('all', { q: query || undefined, page, filter, label })
    return { ...result, on: query ? ('server' as const) : null }
  }
  const custom = customFolderOfList(folder)
  if (custom) {
    // A folder of your own: the server's list.
    const result = await mail.list('custom', {
      q: query || undefined,
      page,
      filter,
      customFolder: custom,
    })
    return { ...result, on: query ? ('server' as const) : null }
  }
  const account = accountOfList(folder)
  const system = account ? 'inbox' : (folder as SystemFolder)
  // Search on the device keeps to the same mailboxes as the server's list.
  const scope = account ? { only: account } : system === 'inbox' ? { except: leftOutOfInbox() } : {}
  // The copy on the device has the server's mail only: with mailboxes kept on
  // this computer too, or Private ones, each is searched where it is (mail.list).
  if (query && !localMail.inUse && !privateMail.here) {
    const local = await searchLocally(system, query, filter, page, false, scope).catch(() => null)
    if (local) return { ...local, on: 'device' as const }
  }
  try {
    const result = await mail.list(system, { q: query || undefined, page, filter, account })
    const here = !serverMail.keeps || mailLock.value !== 'off'
    return { ...result, on: query ? (here ? ('device' as const) : ('server' as const)) : null }
  } catch (error) {
    if (query && error instanceof OfflineError) {
      if (mailLock.value !== 'off') throw error
      const partial = await searchLocally(system, query, filter, page, true, scope).catch(
        () => null
      )
      if (partial) return { ...partial, on: 'device' as const }
    }
    throw error
  }
}

// This device's keys were unlocked (or reset): the list can be read now.
watch(mailLock, (now, before) => {
  if (before !== 'off' && now === 'ready') void refresh()
})
// Shown as "Encrypted message" for want of keys, then they came: shown again.
// Also when they came before it was known that mail is encrypted ("off" to "ready").
watch([mailKeys, shownLocked], ([now, missed]) => {
  if (!now || !missed || mailLock.value === 'locked') return
  shownLocked.value = false
  void refresh()
})

// The copy on the device changed: a search on screen runs again.
onLocalSearchChanged(() => {
  if (store.query) void loadFolder()
})

/** When the Inbox and the counts here were last the server's, or changed here. */
const current = { inbox: 0, counts: 0 }

/** Another account signs in: nothing here is theirs. */
export function resetStore() {
  const empty = { counts: null, mailboxes: {}, messages: [], selected: [], page: 1, hasMore: false }
  Object.assign(store, empty)
  Object.assign(current, { inbox: 0, counts: 0 })
}

/**
 * Shows the mail the iPhone fetched while the app was closed, where it's
 * newer than what's here. Whatever loads from the server comes after it.
 */
export async function showReadyMail() {
  const ready = await readReadyMail()
  if (!ready) return
  if (ready.at > current.counts) {
    store.counts = ready.folders
    store.mailboxes = ready.mailboxes ?? store.mailboxes
  }
  const onInbox = store.folder === 'inbox' && !store.query && !store.filter
  // Further down the list, it stays where it is until the server answers.
  if (!onInbox || store.page > 1 || ready.at <= current.inbox) return
  store.messages = [...ready.inbox.messages]
  store.hasMore = ready.inbox.hasMore
  store.selected = store.selected.filter((id) => store.messages.some((m) => m.id === id))
}

let generation = 0

const checkListeners = new Set<() => void>()
/** Called after each check for mail, timed or asked for (for new-mail notifications). */
export function onMailChecked(listener: () => void) {
  checkListeners.add(listener)
  return () => checkListeners.delete(listener)
}

/** Loads the first page of a folder (or the same one again, keeping the place). */
export async function loadFolder(
  folder: ListFolder = store.folder,
  query = store.query,
  filter = store.filter
) {
  const changed = folder !== store.folder || query !== store.query || filter !== store.filter
  store.folder = folder
  store.query = query
  store.filter = filter
  if (changed) {
    store.messages = []
    store.page = 1
    store.selected = []
    if (folder === 'inbox') void showReadyMail()
  }
  const mine = ++generation
  store.loading = true
  try {
    // Reloading keeps every page already shown.
    const pages = changed ? 1 : store.page
    let messages: MessageSummary[] = []
    let hasMore = false
    let on: Store['searchedOn'] = null
    for (let page = 1; page <= pages; page++) {
      const result = await listPage(folder, query, filter, page)
      messages = messages.concat(result.messages)
      hasMore = result.hasMore
      on = result.on
      if (!hasMore) break
    }
    if (mine !== generation) return
    store.messages = messages
    store.hasMore = hasMore
    store.searchedOn = on
    store.failed = false
    // Ticks stay only on messages still listed.
    store.selected = store.selected.filter((id) => messages.some((m) => m.id === id))
    if (folder === 'inbox' && !query && !filter) current.inbox = Date.now()
  } catch (error) {
    if (mine !== generation) return
    store.failed = true
    if (store.messages.length) toast.error((error as Error).message)
  } finally {
    if (mine === generation) store.loading = false
  }
}

export async function loadMore() {
  if (!store.hasMore || store.loading) return
  store.loading = true
  const mine = generation
  try {
    const result = await listPage(store.folder, store.query, store.filter, store.page + 1)
    if (mine !== generation) return
    store.page = result.page
    store.messages = store.messages.concat(result.messages)
    store.hasMore = result.hasMore
  } catch (error) {
    toast.error((error as Error).message)
  } finally {
    store.loading = false
  }
}

export async function loadCounts() {
  const user = appState.user?.id
  try {
    const { folders, mailboxes, unread } = await mail.folders()
    if (appState.user?.id !== user) return
    Object.assign(store, { counts: folders, mailboxes })
    current.counts = Date.now()
    countMailOnIcon(unread)
  } catch {
    // The sidebar keeps the counts it had.
  }
}

export function refresh() {
  forgetLocalResults()
  void syncLocalSearch()
  return Promise.all([loadFolder(), loadCounts()])
}

/** The list and counts again, without the refresh button spinning for it (more mail came in). */
export async function refreshQuietly() {
  if (store.loading) return
  store.quiet = true
  try {
    await Promise.all([loadFolder(), loadCounts()])
  } finally {
    store.quiet = false
  }
}

/** The check going on, and whether someone asked for it (a timed one says nothing). */
let checking: Promise<void> | undefined
let asked = false
/** The folder that was open, which it looks in too. */
let checkedFor: ListFolder | undefined

/** While mail comes in, what's there by then shows this often. */
const SHOW_EVERY_MS = 3000

/** Meanwhile what came in shows, whichever mailbox or folder it's from: no slow one holds up the others. */
async function showingWhatComes<T>(work: Promise<T>) {
  const timer = setInterval(() => {
    if (document.visibilityState === 'hidden') return
    // Private mail comes to the vault, and shows once this page has it from there.
    void syncPrivateMail()
    void refreshQuietly()
  }, SHOW_EVERY_MS)
  try {
    return await work
  } finally {
    clearInterval(timer)
  }
}

/**
 * Checks every mail account's Inbox (if any are set up) and the open folder, then
 * reloads. The other folders and older mail come in after that, and show by themselves.
 * Asked for while one is going on, that one counts, and says how it went. If that
 * one is for another folder, one more follows.
 */
export function checkMail(options: { quiet?: boolean } = {}) {
  if (!store.syncing) {
    asked = false
    checking = check()
  } else if (!options.quiet && checkedFor !== store.folder) {
    checkedFor = store.folder
    checking = checking!.then(check)
  }
  if (!options.quiet) asked = true
  return checking
}

async function check() {
  store.syncing = true
  checkedFor = store.folder
  let more = false
  try {
    if (appState.mail?.canFetch) {
      // Also if this fails: one mailbox's problem isn't the others'.
      more = true
      const result = await showingWhatComes(mail.sync(checkedFor))
      more = result.more
      if (result.fetched && asked) {
        toast.success(`${result.fetched} new message${result.fetched === 1 ? '' : 's'}`)
      }
    }
  } catch (error) {
    if (asked) toast.error((error as Error).message)
  } finally {
    store.syncing = false
    void syncLocalSearch(true)
    await refresh()
    checkListeners.forEach((fn) => fn())
  }
  if (more) void rest()
}

/** The other folders and older mail, after the Inboxes. */
async function rest() {
  await showingWhatComes(mail.syncRest())
  void syncLocalSearch(true)
  void refreshQuietly()
}

/** Shows a change in the list at once (the server already has it). */
export function patchListed(summary: MessageSummary) {
  void patchLocally(summary)
  patchReady(summary)
  current.inbox = Date.now()
  const index = store.messages.findIndex((m) => m.id === summary.id)
  if (index === -1) return
  const label = labelOfList(store.folder)
  const custom = customFolderOfList(store.folder)
  const account = accountOfList(store.folder)
  const stays = label
    ? summary.labelIds.includes(label) && !['trash', 'junk'].includes(summary.folder)
    : custom
      ? summary.folder === 'custom' && summary.customFolderId === custom
      : summary.folder === (account ? 'inbox' : store.folder)
  if (!stays) store.messages.splice(index, 1)
  else store.messages[index] = summary
}

export function dropListed(id: number) {
  current.inbox = Date.now()
  // Moved or deleted: the copy on the device catches up now.
  forgetLocalResults()
  void syncLocalSearch(true)
  const index = store.messages.findIndex((m) => m.id === id)
  if (index !== -1) store.messages.splice(index, 1)
}

/* -------------------------------- Selection ------------------------------- */

export function toggleSelected(id: number) {
  const index = store.selected.indexOf(id)
  if (index === -1) store.selected.push(id)
  else store.selected.splice(index, 1)
}

export function selectAll(on: boolean) {
  store.selected = on ? store.messages.map((m) => m.id) : []
}

/** Applies one change to every ticked message (or the ids given). */
export async function bulkChange(
  action: BulkAction,
  folder?: Folder,
  ids = store.selected,
  until?: string,
  extra: { flagColor?: FlagColor; labelId?: number; customFolderId?: number } = {}
) {
  if (!ids.length) return false
  try {
    const result = await mail.bulk([...ids], action, { folder, until, ...extra })
    const count = result.changed
    if (action === 'delete' || action === 'move') {
      const where =
        action === 'delete'
          ? store.folder === 'trash'
            ? 'deleted for good'
            : 'moved to Trash'
          : 'moved'
      toast.success(`${count} message${count === 1 ? '' : 's'} ${where}.`)
    }
    store.selected = []
    announceChange()
    await refresh()
    return true
  } catch (error) {
    toast.error((error as Error).message)
    return false
  }
}
