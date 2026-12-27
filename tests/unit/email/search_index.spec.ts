import { test } from '@japa/runner'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

/**
 * The phone and desktop apps' on-device search copy
 * (frontend/mail/lib/search_index.ts), run against an in-memory IndexedDB.
 * Loaded by path at run time: it's browser code, outside the server's
 * type checking.
 */
const MODULE = '../../../frontend/mail/lib/search_index.js'

type Feed = {
  id: number
  folder: string
  mailAccountId?: number
  subject: string
  text?: string
  from?: string
  date?: string
  isRead?: boolean
  isStarred?: boolean
  hasAttachments?: boolean
  updated?: number
}

/** A pretend server: a list of messages and the feed SearchController sends. */
function fakeServer(initial: Feed[], pageSize = 2) {
  let clock = 0
  const messages = new Map<number, Feed>()
  const put = (m: Feed) => messages.set(m.id, { ...m, updated: ++clock })
  initial.forEach(put)
  const toFeed = (m: Feed) => ({
    id: m.id,
    folder: m.folder,
    mailAccountId: m.mailAccountId ?? null,
    from: { name: '', address: m.from ?? 'someone@example.com' },
    to: [],
    cc: [],
    bcc: [],
    subject: m.subject,
    snippet: '',
    text: m.text ?? '',
    isRead: m.isRead ?? false,
    isStarred: m.isStarred ?? false,
    hasAttachments: m.hasAttachments ?? false,
    date: m.date ?? new Date(Date.UTC(2026, 0, m.id)).toISOString(),
  })
  const pages: (string | null)[] = []
  return {
    put,
    remove: (id: number) => messages.delete(id),
    pages,
    async page(cursor: string | null) {
      pages.push(cursor)
      const after = cursor ? JSON.parse(cursor) : { u: 0 }
      const changed = [...messages.values()]
        .filter((m) => m.updated! > after.u)
        .sort((a, b) => a.updated! - b.updated!)
      const page = changed.slice(0, pageSize)
      const last = page.at(-1)
      return {
        messages: page.map(toFeed),
        cursor: JSON.stringify({ u: last ? last.updated : after.u }),
        more: changed.length > pageSize,
        count: messages.size,
        idSum: [...messages.keys()].reduce((a, b) => a + b, 0),
      }
    },
    async ids() {
      return [...messages.keys()]
    },
  }
}

const MAIL: Feed[] = [
  { id: 1, folder: 'inbox', subject: 'March invoice', from: 'billing@acme.example' },
  { id: 2, folder: 'inbox', subject: 'Lunch on Friday?', text: 'The café near the office.' },
  { id: 3, folder: 'archive', subject: 'Old invoice', from: 'billing@acme.example' },
  { id: 4, folder: 'inbox', subject: 'Newsletter: invoices explained', isStarred: true },
  { id: 5, folder: 'inbox', subject: '東京都の会議', hasAttachments: true, isRead: true },
]

async function openIndex(name: string) {
  ;(globalThis as any).IDBKeyRange = IDBKeyRange
  const { SearchIndex } = await import(MODULE)
  const index = new SearchIndex(new IDBFactory(), name)
  await index.open('https://mail.example|1')
  return index
}

test.group('On-device search copy', () => {
  test('takes in every page, then searches by the start of words', async ({ assert }) => {
    const server = fakeServer(MAIL)
    const index = await openIndex('a')
    const { changed } = await index.sync(server.page, server.ids)
    assert.equal(changed, 5)
    assert.isTrue(index.current.complete)
    assert.equal(index.current.count, 5)
    assert.isAbove(server.pages.length, 2)

    // Newest first, this folder only, prefixes match.
    assert.deepEqual(await index.search('inbox', 'invoice'), [4, 1])
    assert.deepEqual(await index.search('inbox', 'invo'), [4, 1])
    assert.deepEqual(await index.search('archive', 'invoice'), [3])
    assert.deepEqual(await index.search('inbox', 'cafe'), [2])
    assert.deepEqual(await index.search('inbox', '東京'), [5])
    assert.deepEqual(await index.search('inbox', 'nothing-like-this'), [])
    assert.isNull(await index.search('inbox', '   '))

    // Fields, states, filters and exclusions.
    assert.deepEqual(await index.search('inbox', 'from:billing'), [1])
    assert.deepEqual(await index.search('inbox', 'invoice -newsletter'), [1])
    assert.deepEqual(await index.search('inbox', 'is:starred'), [4])
    assert.deepEqual(await index.search('inbox', 'invoice', 'starred'), [4])
    assert.deepEqual(await index.search('inbox', 'has:attachment'), [5])

    const [summary] = await index.summaries([1])
    assert.equal(summary.subject, 'March invoice')
    assert.notProperty(summary, 'text')
  })

  test('takes only what changed, drops what was deleted, and shows a change made here at once', async ({
    assert,
  }) => {
    const server = fakeServer(MAIL)
    const index = await openIndex('b')
    await index.sync(server.page, server.ids)

    server.put({ ...MAIL[1], folder: 'archive' })
    server.put({ id: 6, folder: 'inbox', subject: 'Another invoice' })
    server.remove(4)
    server.pages.length = 0
    const { changed } = await index.sync(server.page, server.ids)
    assert.equal(changed, 3)
    // It started from where the last sync ended.
    assert.notEqual(server.pages[0], null)

    assert.deepEqual(await index.search('inbox', 'invoice'), [6, 1])
    assert.deepEqual(await index.search('archive', 'lunch'), [2])
    assert.deepEqual(await index.search('inbox', 'lunch'), [])
    assert.equal(index.current.count, 5)

    // Nothing new: nothing changes.
    const quiet = await index.sync(server.page, server.ids)
    assert.equal(quiet.changed, 0)

    // A change made here shows at once.
    const secondIndex = await openIndex('c')
    await secondIndex.sync(server.page, server.ids)
    const [summary] = await secondIndex.summaries([1])
    await secondIndex.patch({ ...summary, isStarred: true, folder: 'archive' })
    assert.deepEqual(await secondIndex.search('archive', 'invoice is:starred'), [1])
    assert.deepEqual(await secondIndex.search('inbox', 'march'), [])
  })

  test('looks at one mailbox, or at all but some', async ({ assert }) => {
    const mail = MAIL.map((m) => ({ ...m, mailAccountId: { 1: 7, 2: 7, 4: 12 }[m.id] }))
    const server = fakeServer(mail)
    const index = await openIndex('g')
    await index.sync(server.page, server.ids)
    assert.deepEqual(await index.search('inbox', 'invoice', null, { only: 7 }), [1])
    assert.deepEqual(await index.search('inbox', 'invoice', null, { except: [7] }), [4])
    // Mail of no account is always in.
    assert.deepEqual(await index.search('inbox', 'is:read', null, { except: [7, 12] }), [5])
    // Marking it read here keeps its mailbox.
    const [summary] = await index.summaries([1])
    await index.patch({ ...summary, isRead: true })
    assert.deepEqual(await index.search('inbox', 'invoice', null, { only: 7 }), [1])
    // A word that looks like the mark finds nothing by it.
    assert.deepEqual(await index.search('inbox', 'account'), [])
  })

  test('a copy from before mailboxes were noted is taken in again', async ({ assert }) => {
    ;(globalThis as any).IDBKeyRange = IDBKeyRange
    const { SearchIndex } = await import(MODULE)
    const factory = new IDBFactory()
    const first = new SearchIndex(factory, 'h')
    await first.open('https://mail.example|1')
    await first.sync(fakeServer(MAIL).page, async () => MAIL.map((m) => m.id))
    // As the version before this one left it.
    const meta = (first as any).db.transaction('meta', 'readwrite').objectStore('meta')
    const state = first.current
    await new Promise((resolve) => {
      meta.put({ key: 'state', ...state }).onsuccess = resolve
    })
    first.close()

    const second = new SearchIndex(factory, 'h')
    const opened = await second.open('https://mail.example|1')
    assert.isFalse(opened.complete)
    assert.isNull(opened.cursor)
    // Still searchable meanwhile (offline), and whole again after a sync.
    assert.deepEqual(await second.search('inbox', 'invoice'), [4, 1])
    const server = fakeServer(MAIL.map((m) => ({ ...m, mailAccountId: 7 })))
    await second.sync(server.page, server.ids)
    assert.isTrue(second.current.complete)
    assert.deepEqual(await second.search('inbox', 'invoice', null, { only: 7 }), [4, 1])
    second.close()
    const third = new SearchIndex(factory, 'h')
    const reopened = await third.open('https://mail.example|1')
    assert.isTrue(reopened.complete)
  })

  test("another user's copy is emptied before it's used", async ({ assert }) => {
    ;(globalThis as any).IDBKeyRange = IDBKeyRange
    const { SearchIndex } = await import(MODULE)
    const factory = new IDBFactory()
    const first = new SearchIndex(factory, 'd')
    await first.open('https://mail.example|1')
    const server = fakeServer(MAIL)
    await first.sync(server.page, server.ids)
    first.close()

    const second = new SearchIndex(factory, 'd')
    const state = await second.open('https://mail.example|2')
    assert.equal(state.count, 0)
    assert.isFalse(state.complete)
    assert.deepEqual(await second.search('inbox', 'invoice'), [])
  })

  test('many matches are put in order from the date index', async ({ assert }) => {
    const many: Feed[] = Array.from({ length: 2_100 }, (_, i) => ({
      id: i + 1,
      folder: 'inbox',
      subject: `Report ${i + 1}`,
      date: new Date(Date.UTC(2026, 0, 1) + (i % 7) * 86_400_000 + i * 1000).toISOString(),
    }))
    const server = fakeServer(many, 500)
    const index = await openIndex('e')
    await index.sync(server.page, server.ids)
    const ids: number[] = await index.search('inbox', 'report')
    assert.lengthOf(ids, 2_100)
    const [first, second] = await index.summaries(ids.slice(0, 2))
    assert.isAtLeast(Date.parse(first.date), Date.parse(second.date))
  }).timeout(60_000)
})
