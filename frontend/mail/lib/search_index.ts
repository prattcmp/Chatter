/**
 * The phone app's own searchable copy of your mail, kept in the
 * device's IndexedDB, so search runs on the device: as you type, without
 * asking the server, and with no connection at all.
 *
 * There's another of the same kind for Private mail, filled from this device's
 * own copy of the vault.
 *
 * It holds each message's list details (what the list shows) and the words
 * it's found by (shared/search_terms.ts), not whole messages: opening one
 * still fetches it from the server. It's filled from the server's search
 * feed (GET /api/search/changes, SearchController) and after that takes
 * only what changed.
 *
 * Two stores:
 * - `messages`: { id, folder, t (the date, in ms), sig, summary }, with an
 *   index by folder and date, for listing results newest first;
 * - `terms`: { id, terms }, with a multi-entry index on the terms, so a
 *   word (or the start of one) finds its messages without reading them.
 *
 * Plain TypeScript with the IndexedDB factory passed in, so the tests can
 * run it in Node (tests/unit/search_index.spec.ts). The app's wiring is in
 * lib/local_search.ts.
 */
import {
  accountTerm,
  messageTerms,
  parseQuery,
  isEmptyQuery,
  type QueryTerm,
  type SearchSource,
} from '../../../shared/mail/search_terms.js'
import { ID_SUM } from '../../../shared/mail/private/core.js'

/** What the list shows for a message (lib/mail.ts's MessageSummary). */
export type Summary = {
  id: number
  folder: string
  date: string
  isRead: boolean
  isStarred: boolean
  hasAttachments: boolean
  [key: string]: unknown
}

/** One message from the feed: its summary and what it's found by. */
export type FeedMessage = Summary & Omit<SearchSource, 'folder' | 'isRead' | 'isStarred'>

export type FeedPage = {
  messages: FeedMessage[]
  cursor: string | null
  more: boolean
  count: number
  idSum: number
}

export type IndexState = {
  /** Whose mail this is: the server and the user (lib/local_search.ts). */
  owner: string
  cursor: string | null
  /** Whether every message has been taken in at least once. */
  complete: boolean
  syncedAt: number | null
  count: number
}

/** Which of the messages found to keep, by what the list shows of them. */
export type Keep = (summary: Summary) => boolean

/** Which mail accounts' messages a search looks at: one's, or all but some. */
export type AccountScope = { only?: number | null; except?: number[] }

type MessageRow = { id: number; folder: string; t: number; sig: string; summary: Summary }
type TermsRow = { id: number; terms: string[] }

const DB_VERSION = 1

/**
 * What the copy holds for each message. When that grows, a copy taken in
 * before is taken in again (and searched only offline until it has been).
 * 2: the mail account each message came to.
 */
const CONTENT_VERSION = 2

/** Above this many matches, results are put in order from the date index instead. */
const SORT_IN_MEMORY = 2_000

/**
 * A term with more matches than this many times the messages still in the
 * running is checked against those messages' own terms instead of being
 * looked up (reading a few hundred rows beats reading 50,000 keys).
 */
const CHECK_RATIO = 20

/* ----------------------------- IndexedDB, as promises ---------------------------- */

function done<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function finished(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('Search copy: transaction aborted'))
  })
}

/** A small, fast fingerprint of the text (to notice that a message changed). */
function hash(text: string) {
  let h = 5381
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 33) ^ text.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

const range = ({ term, exact }: QueryTerm) =>
  exact ? IDBKeyRange.only(term) : IDBKeyRange.bound(term, `${term}\uffff`)

const matches = (terms: string[], { term, exact }: QueryTerm) =>
  exact ? terms.includes(term) : terms.some((t) => t.startsWith(term))

/** The terms for the list's filters (Unread, Starred, Has files). */
export const FILTER_TERMS: Record<string, string> = {
  unread: 'is:unread',
  starred: 'is:starred',
  attachments: 'has:attachment',
}

export class SearchIndex {
  static readonly DEFAULT_NAME = 'chatter-mail-search'

  private db: IDBDatabase | null = null
  private state: IndexState | null = null

  constructor(
    private readonly factory: IDBFactory,
    private readonly name = SearchIndex.DEFAULT_NAME
  ) {}

  /** Opens the copy for this owner, emptying it first if it was someone else's. */
  async open(owner: string): Promise<IndexState> {
    if (!this.db) {
      const request = this.factory.open(this.name, DB_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        const messages = db.createObjectStore('messages', { keyPath: 'id' })
        messages.createIndex('folder_time', ['folder', 't'])
        const terms = db.createObjectStore('terms', { keyPath: 'id' })
        terms.createIndex('terms', 'terms', { multiEntry: true })
        db.createObjectStore('meta', { keyPath: 'key' })
      }
      this.db = await done(request)
      // Another tab or window upgrading the database: step aside.
      this.db.onversionchange = () => this.close()
    }
    const saved = await this.readState()
    if (saved?.owner === owner) {
      const { version, ...state } = saved
      this.state = version === CONTENT_VERSION ? state : { ...state, cursor: null, complete: false }
    } else {
      await this.wipe()
      this.state = { owner, cursor: null, complete: false, syncedAt: null, count: 0 }
      await this.writeState()
    }
    return { ...this.state }
  }

  get current(): IndexState | null {
    return this.state ? { ...this.state } : null
  }

  close() {
    this.db?.close()
    this.db = null
    this.state = null
  }

  /** Empties the copy (signing out, turning it off, or starting again). */
  async clear() {
    await this.wipe()
    if (this.state) {
      Object.assign(this.state, { cursor: null, complete: false, syncedAt: null, count: 0 })
      await this.writeState()
    }
  }

  /**
   * Brings the copy up to date: every page of changes since last time, then
   * drops messages that are gone (when the server's count and id total
   * don't match ours). Returns how many messages were added, changed or
   * dropped, so a search on screen can run again.
   */
  async sync(
    fetchPage: (cursor: string | null) => Promise<FeedPage>,
    fetchIds: () => Promise<number[]>,
    onProgress?: (state: IndexState) => void
  ): Promise<{ changed: number }> {
    const state = this.need()
    let changed = 0
    let last: FeedPage | null = null
    for (let pass = 0; pass < 2; pass++) {
      do {
        last = await fetchPage(state.cursor)
        changed += await this.apply(last.messages)
        state.cursor = last.cursor
        state.count = await this.count()
        await this.writeState()
        onProgress?.({ ...state })
      } while (last.more)

      const { count, sum } = await this.totals()
      if (count === last.count && sum === last.idSum % ID_SUM) break
      const ids = new Set(await fetchIds())
      const local = await this.keys()
      const gone = local.filter((id) => !ids.has(id))
      if (gone.length) {
        await this.remove(gone)
        changed += gone.length
      }
      // The server has messages we never got: take everything in again.
      if (ids.size > local.length - gone.length) state.cursor = null
      else break
    }
    state.complete = true
    state.syncedAt = Date.now()
    state.count = await this.count()
    await this.writeState()
    onProgress?.({ ...state })
    return { changed }
  }

  /**
   * The ids of the messages in a folder that match a query (and the list's
   * filter), newest first, or null when the query asks for nothing.
   * `accounts` limits it to some mail accounts' messages, `keep` to some
   * others (a label's, say). "all" is every folder but Trash and Junk.
   */
  async search(
    folder: string,
    query: string,
    filter: string | null = null,
    accounts: AccountScope = {},
    keep: Keep | null = null
  ) {
    const parsed = parseQuery(query)
    if (isEmptyQuery(parsed)) return null
    // Only words to leave out: everything else in the folder is a match.
    if (folder === 'all' && !parsed.include.length) return null
    const db = this.need() && this.db!
    const everywhere = folder === 'all'
    const include = [...parsed.include]
    if (!everywhere) include.push({ term: `in:${folder}`, exact: true })
    if (filter && FILTER_TERMS[filter]) include.push({ term: FILTER_TERMS[filter], exact: true })
    if (accounts.only) include.push({ term: accountTerm(accounts.only), exact: true })
    const exclude = [
      ...parsed.exclude,
      ...(everywhere ? ['in:trash', 'in:junk'].map((term) => ({ term, exact: true })) : []),
      ...(accounts.except ?? []).map((id) => ({ term: accountTerm(id), exact: true })),
    ]

    const tx = db.transaction(['messages', 'terms'], 'readonly')
    const index = tx.objectStore('terms').index('terms')
    const counts = await Promise.all(include.map((q) => done(index.count(range(q)))))
    const order = include.map((q, i) => ({ q, n: counts[i] })).sort((a, b) => a.n - b.n)
    if (order[0].n === 0) return []

    let candidates = new Set((await done(index.getAllKeys(range(order[0].q)))) as number[])
    let rows: Map<number, string[]> | null = null
    const termsOf = async () => {
      if (!rows) {
        const store = tx.objectStore('terms')
        const found = await Promise.all(
          [...candidates].map((id) => done(store.get(id) as IDBRequest<TermsRow | undefined>))
        )
        rows = new Map(found.filter(Boolean).map((row) => [row!.id, row!.terms]))
      }
      return rows
    }
    const narrow = async (q: QueryTerm, n: number, having: boolean) => {
      if (!candidates.size) return
      if (candidates.size <= SORT_IN_MEMORY && n > candidates.size * CHECK_RATIO) {
        const terms = await termsOf()
        candidates = new Set(
          [...candidates].filter((id) => matches(terms.get(id) ?? [], q) === having)
        )
        return
      }
      const ids = new Set((await done(index.getAllKeys(range(q)))) as number[])
      candidates = new Set([...candidates].filter((id) => ids.has(id) === having))
    }
    for (const { q, n } of order.slice(1)) await narrow(q, n, true)
    for (const q of exclude) await narrow(q, await done(index.count(range(q))), false)
    if (!candidates.size) return []

    const messages = tx.objectStore('messages')
    if (candidates.size <= SORT_IN_MEMORY || everywhere || keep) {
      const found = await Promise.all(
        [...candidates].map((id) => done(messages.get(id) as IDBRequest<MessageRow | undefined>))
      )
      return found
        .filter((row): row is MessageRow => Boolean(row) && (!keep || keep(row!.summary)))
        .sort((a, b) => b.t - a.t || b.id - a.id)
        .map((row) => row.id)
    }
    // Many matches: walk the folder newest first and keep those that match.
    const ordered: number[] = []
    const cursorRequest = messages
      .index('folder_time')
      .openKeyCursor(IDBKeyRange.bound([folder, -Infinity], [folder, Infinity]), 'prev')
    await new Promise<void>((resolve, reject) => {
      cursorRequest.onerror = () => reject(cursorRequest.error)
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result
        if (!cursor) return resolve()
        const id = cursor.primaryKey as number
        if (candidates.has(id)) ordered.push(id)
        cursor.continue()
      }
    })
    return ordered
  }

  /** The list details of these messages, in the order given. */
  async summaries(ids: number[]): Promise<Summary[]> {
    if (!ids.length) return []
    const store = this.need() && this.db!.transaction('messages').objectStore('messages')
    const rows = await Promise.all(
      ids.map((id) => done(store.get(id) as IDBRequest<MessageRow | undefined>))
    )
    return rows.filter((row): row is MessageRow => Boolean(row)).map((row) => row.summary)
  }

  /**
   * The people in the copy, most written to first, for suggestions as an
   * address is typed (the server makes them from mail it can read).
   */
  async people(): Promise<{ name: string; address: string }[]> {
    type Person = { name?: string | null; address?: string | null }
    const store = this.need() && this.db!.transaction('messages').objectStore('messages')
    const found = new Map<string, { name: string; address: string; score: number; t: number }>()
    const rows = (await done(store.getAll())) as MessageRow[]
    for (const { summary, folder, t } of rows) {
      if (folder === 'junk' || folder === 'trash' || folder === 'drafts') continue
      const sent = folder === 'sent'
      const people = (sent ? summary.to : [summary.from]) as (Person | null)[] | undefined
      for (const person of people ?? []) {
        const address = person?.address?.toLowerCase()
        if (!address) continue
        const known = found.get(address) ?? { name: '', address, score: 0, t: 0 }
        // Writing to someone counts more than hearing from them.
        known.score += sent ? 3 : 1
        if (person!.name && t >= known.t) known.name = person!.name
        known.t = Math.max(known.t, t)
        found.set(address, known)
      }
    }
    return [...found.values()]
      .sort((a, b) => b.score - a.score || b.t - a.t)
      .map(({ name, address }) => ({ name, address }))
  }

  /** Changes one message's details at once (read, starred, moved) until the next sync. */
  async patch(summary: Summary) {
    const tx = this.need() && this.db!.transaction(['messages', 'terms'], 'readwrite')
    const messages = tx.objectStore('messages')
    const terms = tx.objectStore('terms')
    const row = (await done(messages.get(summary.id))) as MessageRow | undefined
    const termRow = (await done(terms.get(summary.id))) as TermsRow | undefined
    if (row && termRow) {
      const next = { ...row.summary, ...summary }
      messages.put({ ...row, folder: next.folder, summary: next })
      const kept = termRow.terms.filter((t) => !/^(in|is|has):/.test(t))
      terms.put({ id: summary.id, terms: [...kept, ...stateTerms(next)] })
    }
    await finished(tx)
  }

  /* --------------------------------- Inside -------------------------------- */

  private need() {
    if (!this.db || !this.state) throw new Error('Search copy: not open')
    return this.state
  }

  private async apply(feed: FeedMessage[]) {
    if (!feed.length) return 0
    const tx = this.db!.transaction(['messages', 'terms'], 'readwrite')
    const messages = tx.objectStore('messages')
    const terms = tx.objectStore('terms')
    const existing = await Promise.all(
      feed.map((m) => done(messages.get(m.id) as IDBRequest<MessageRow | undefined>))
    )
    let changed = 0
    feed.forEach((message, i) => {
      const { cc, bcc, text, ...summary } = message
      const sig = hash(JSON.stringify(summary) + JSON.stringify([cc, bcc]) + text)
      if (existing[i]?.sig === sig) return
      changed++
      messages.put({
        id: message.id,
        folder: message.folder,
        t: Date.parse(message.date) || 0,
        sig,
        summary,
      } satisfies MessageRow)
      terms.put({ id: message.id, terms: messageTerms(message) } satisfies TermsRow)
    })
    await finished(tx)
    return changed
  }

  private async remove(ids: number[]) {
    const tx = this.db!.transaction(['messages', 'terms'], 'readwrite')
    for (const id of ids) {
      tx.objectStore('messages').delete(id)
      tx.objectStore('terms').delete(id)
    }
    await finished(tx)
  }

  private async keys() {
    const store = this.db!.transaction('messages').objectStore('messages')
    return (await done(store.getAllKeys())) as number[]
  }

  private async count() {
    return done(this.db!.transaction('messages').objectStore('messages').count())
  }

  private async totals() {
    const keys = await this.keys()
    return {
      count: keys.length,
      sum: keys.reduce((sum, id) => (sum + (id % ID_SUM)) % ID_SUM, 0),
    }
  }

  private async wipe() {
    if (!this.db) return
    const tx = this.db.transaction(['messages', 'terms'], 'readwrite')
    tx.objectStore('messages').clear()
    tx.objectStore('terms').clear()
    await finished(tx)
  }

  private async readState() {
    const store = this.db!.transaction('meta').objectStore('meta')
    const row = (await done(store.get('state'))) as
      (IndexState & { key: string; version?: number }) | undefined
    if (!row) return null
    const { owner, cursor, complete, syncedAt, count, version } = row
    return { owner, cursor, complete, syncedAt, count, version }
  }

  private async writeState() {
    const tx = this.db!.transaction('meta', 'readwrite')
    tx.objectStore('meta').put({ key: 'state', version: CONTENT_VERSION, ...this.state })
    await finished(tx)
  }
}

/** The folder and state terms of a message (see messageTerms). */
function stateTerms(summary: Summary) {
  const terms = [`in:${summary.folder}`, summary.isRead ? 'is:read' : 'is:unread']
  if (summary.isStarred) terms.push('is:starred')
  if (summary.hasAttachments) terms.push('has:attachment')
  return terms
}
