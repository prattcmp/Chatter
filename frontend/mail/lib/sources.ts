/**
 * Where the Email tab's mail comes from: the Chatter server, and in the
 * desktop app also the mail engine for mailboxes kept on this computer
 * (lib/local_engine.ts). One message lives in one place, told by the sign of
 * its id; a folder, a count or a search is both put together.
 *
 * If the engine is down the tab carries on with the server's mail and says
 * so (`localMail.problem`), rather than failing.
 */
import { reactive } from 'vue'
import { localMailInUse, LocalEngineError, isLocalId } from '~/mail/lib/local_engine'

export const localMail = reactive({
  /** Something is kept on this computer (the engine answers for it). */
  inUse: false,
  /** Why mailboxes on this computer aren't showing just now, if they aren't. */
  problem: null as string | null,
})

let checked: Promise<boolean> | null = null

/** Whether to ask the engine at all (asked once; again after a mailbox is added here). */
export function askEngine() {
  checked ??= localMailInUse().then((inUse) => (localMail.inUse = inUse))
  return checked
}

/** After adding or removing a mailbox here. */
export function recheckEngine() {
  checked = null
  return askEngine()
}

/**
 * The same question to both. The engine's answer is null when nothing is
 * kept here, or when it can't answer (the problem is shown instead).
 */
export async function both<S, L = S>(
  fromServer: () => Promise<S>,
  fromEngine: () => Promise<L>
): Promise<[S, L | null]> {
  const asking = askEngine().then(async (inUse) => {
    if (!inUse) return null
    try {
      const answer = await fromEngine()
      localMail.problem = null
      return answer
    } catch (error) {
      localMail.problem =
        error instanceof LocalEngineError
          ? error.message
          : `Mailboxes on this computer: ${(error as Error).message}`
      return null
    }
  })
  const [server, local] = await Promise.all([fromServer(), asking])
  return [server, local]
}

/** One message (or draft, attachment, account): asked where it lives. */
export const where = <T>(id: number, fromServer: () => Promise<T>, fromEngine: () => Promise<T>) =>
  isLocalId(id) ? fromEngine() : fromServer()

/** Ids split by where they live. */
export function split(ids: number[]) {
  return { server: ids.filter((id) => !isLocalId(id)), local: ids.filter(isLocalId) }
}

/* ----------------------------- Counts, merged ----------------------------- */

type Count = { total: number; unread: number }

/** Folder counts, added up. */
export function addCounts<K extends string>(
  a: Record<K, Count>,
  b: Record<K, Count> | null
): Record<K, Count> {
  if (!b) return a
  const out = { ...a }
  for (const key of Object.keys(b) as K[]) {
    const mine = out[key] ?? { total: 0, unread: 0 }
    out[key] = { total: mine.total + b[key].total, unread: mine.unread + b[key].unread }
  }
  return out
}

/** Labels or your own folders (the same ids in both): their counts added up. */
export function addCountsById<T extends Count & { id: number }>(server: T[], local: T[] | null) {
  if (!local) return server
  const byId = new Map(local.map((item) => [item.id, item]))
  return server.map((item) => {
    const there = byId.get(item.id)
    return there
      ? { ...item, total: item.total + there.total, unread: item.unread + there.unread }
      : item
  })
}

/* ----------------------------- Lists, merged ------------------------------ */

type Page<M> = { messages: M[]; page: number; hasMore: boolean; total: number }
type Dated = { date: string }

type Feed<M> = { buffer: M[]; nextPage: number; hasMore: boolean; total: number }

/**
 * Pages of one list from both, merged newest first and in order across
 * pages: a message is only shown once neither side could still have a
 * newer one on a later page. Each page from a side is asked for once.
 */
class MergedList<M extends Dated> {
  private feeds: Feed<M>[] = []
  private shown = 0

  constructor(
    private readonly sources: ((page: number) => Promise<Page<M> | null>)[],
    private readonly pageSize: () => number
  ) {
    this.feeds = sources.map(() => ({ buffer: [], nextPage: 1, hasMore: true, total: 0 }))
  }

  private async fill() {
    await Promise.all(
      this.feeds.map(async (feed, i) => {
        if (feed.buffer.length || !feed.hasMore) return
        const page = await this.sources[i](feed.nextPage)
        if (!page) {
          feed.hasMore = false
          return
        }
        feed.buffer.push(...page.messages)
        feed.nextPage = page.page + 1
        feed.hasMore = page.hasMore
        feed.total = page.total
      })
    )
  }

  async next(): Promise<Page<M>> {
    const want = this.pageSize()
    const out: M[] = []
    while (out.length < want) {
      await this.fill()
      const live = this.feeds.filter((f) => f.buffer.length)
      if (!live.length) break
      // The newest head among the sides.
      const feed = live.reduce((a, b) => (a.buffer[0].date >= b.buffer[0].date ? a : b))
      // A side that empties its page but has more fetches it (fill) before the next comparison.
      out.push(feed.buffer.shift()!)
    }
    this.shown += 1
    return {
      messages: out,
      page: this.shown,
      hasMore: this.feeds.some((f) => f.buffer.length || f.hasMore),
      total: this.feeds.reduce((sum, f) => sum + f.total, 0),
    }
  }
}

const lists = new Map<string, MergedList<any>>()

/**
 * Page `page` of a list, from both. Page 1 starts over; later pages carry on
 * from where the last one stopped (as the Email tab asks for them in turn).
 */
export async function mergedPage<M extends Dated>(
  key: string,
  page: number,
  fromServer: (page: number) => Promise<Page<M>>,
  fromEngine: (page: number) => Promise<Page<M>>
): Promise<Page<M>> {
  const inUse = await askEngine()
  if (!inUse) return fromServer(page)
  let list = lists.get(key)
  if (page === 1 || !list) {
    let size = 0
    list = new MergedList<M>(
      [
        async (p) => {
          const result = await fromServer(p)
          size = Math.max(size, result.messages.length)
          return result
        },
        async (p) => {
          const [, result] = await both(
            async () => null,
            () => fromEngine(p)
          )
          if (result) size = Math.max(size, result.messages.length)
          return result
        },
      ],
      // As many as a page from either side holds.
      () => Math.max(size, 1)
    )
    lists.set(key, list)
    // Only the newest few lists are kept.
    if (lists.size > 20) lists.delete(lists.keys().next().value!)
  }
  return list.next()
}
