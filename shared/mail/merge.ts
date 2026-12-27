/**
 * Mail from several places put together: the Chatter server's, Private mail
 * from the person's vault, and in the desktop app its mail engine's for
 * mailboxes kept on the computer (frontend/mail/lib/sources.ts). Pure, so it's tested on its own.
 */

export type Count = { total: number; unread: number }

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

/** Labels (the same ids everywhere): their counts added up. */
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

export type Page<M> = { messages: M[]; page: number; hasMore: boolean; total: number }
type Dated = { date: string }
type Feed<M> = { buffer: M[]; nextPage: number; hasMore: boolean; total: number }

/**
 * Pages of one list from several sources, merged newest first and in order
 * across pages: a message is only shown once no source could still have a
 * newer one on a later page. Each page of a source is asked for once. A
 * source answering null has nothing (it's down, or nothing is kept there).
 */
export class MergedList<M extends Dated> {
  private feeds: Feed<M>[]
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
        feed.hasMore = page.hasMore && page.messages.length > 0
        feed.total = page.total
      })
    )
  }

  async next(): Promise<Page<M>> {
    // How much a page holds is only known once one has come.
    await this.fill()
    const want = this.pageSize()
    const out: M[] = []
    while (out.length < want) {
      // A source that emptied its page but has more fetches it before the next comparison.
      await this.fill()
      const live = this.feeds.filter((f) => f.buffer.length)
      if (!live.length) break
      const feed = live.reduce((a, b) => (a.buffer[0].date >= b.buffer[0].date ? a : b))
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
