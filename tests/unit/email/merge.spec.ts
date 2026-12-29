import { test } from '@japa/runner'
import { pluck } from '#tests/api'
import { MergedList, addCounts, addCountsById, type Page } from '#shared/mail/merge'

type M = { id: string; date: string }

/** A source paging through `items` (newest first), counting the pages it was asked for. */
function source(items: M[], size: number) {
  const asked: number[] = []
  const fetch = async (page: number): Promise<Page<M>> => {
    asked.push(page)
    const messages = items.slice((page - 1) * size, page * size)
    return { messages, page, hasMore: page * size < items.length, total: items.length }
  }
  return { fetch, asked }
}

/** Messages a minute apart, newest first. */
function dated(prefix: string, minutes: number[]) {
  return minutes
    .sort((a, b) => b - a)
    .map((m) => ({ id: `${prefix}${m}`, date: new Date(Date.UTC(2026, 0, 1, 0, m)).toISOString() }))
}

async function all(list: MergedList<M>) {
  const pages: Page<M>[] = []
  do pages.push(await list.next())
  while (pages.at(-1)!.hasMore && pages.length < 50)
  return pages
}

test.group('Mail from two places, merged', () => {
  test('pages stay newest first across both, each message once', async ({ assert }) => {
    const server = source(dated('s', [1, 4, 5, 9, 10, 11, 20, 21]), 3)
    const local = source(dated('l', [2, 3, 6, 12, 13, 30]), 2)
    const pages = await all(new MergedList([server.fetch, local.fetch], () => 3))

    const ids = pages.flatMap((p) => p.messages.map((m) => m.id))
    const dates = pages.flatMap((p) => p.messages.map((m) => m.date))
    assert.deepEqual(dates, [...dates].sort().reverse())
    assert.lengthOf(new Set(ids), 14)
    assert.equal(ids[0], 'l30')
    assert.deepEqual(
      pluck(pages, 'page'),
      pages.map((_, i) => i + 1)
    )
    assert.isFalse(pages.at(-1)!.hasMore)
    assert.equal(pages[0].total, 14)
    // Each page of a source is fetched once.
    assert.deepEqual(server.asked, [1, 2, 3])
    assert.deepEqual(local.asked, [1, 2, 3])
  })

  test('a source with nothing (or down) leaves the other as it was', async ({ assert }) => {
    const server = source(dated('s', [1, 2, 3, 4, 5]), 2)
    const pages = await all(new MergedList([server.fetch, async () => null], () => 2))
    assert.deepEqual(
      pages.map((p) => p.messages.map((m) => m.id)),
      [['s5', 's4'], ['s3', 's2'], ['s1']]
    )
  })

  test('the first page is a whole one when its size comes with it', async ({ assert }) => {
    const server = source(dated('s', [1, 2, 3, 4, 5]), 3)
    let size = 0
    const measured = async (page: number) => {
      const answer = await server.fetch(page)
      size = Math.max(size, answer.messages.length)
      return answer
    }
    const list = new MergedList([measured, async () => null], () => Math.max(size, 1))
    const first = await list.next()
    assert.lengthOf(first.messages, 3)
  })

  test('a source claiming more but sending nothing ends', async ({ assert }) => {
    const stuck = async (page: number): Promise<Page<M>> => ({
      messages: [],
      page,
      hasMore: true,
      total: 0,
    })
    const pages = await all(new MergedList([stuck], () => 2))
    assert.lengthOf(pages, 1)
    assert.isFalse(pages[0].hasMore)
  })

  test('counts are added up', ({ assert }) => {
    assert.deepEqual(
      addCounts(
        { inbox: { total: 3, unread: 1 }, sent: { total: 2, unread: 0 } },
        { inbox: { total: 4, unread: 2 }, sent: { total: 0, unread: 0 } }
      ),
      { inbox: { total: 7, unread: 3 }, sent: { total: 2, unread: 0 } }
    )
    assert.deepEqual(
      addCountsById(
        [
          { id: 1, total: 2, unread: 1 },
          { id: 2, total: 0, unread: 0 },
        ],
        [{ id: 1, total: 5, unread: 5 }]
      ),
      [
        { id: 1, total: 7, unread: 6 },
        { id: 2, total: 0, unread: 0 },
      ]
    )
  })
})
