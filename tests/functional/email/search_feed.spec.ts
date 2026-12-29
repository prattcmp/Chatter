import { test } from '@japa/runner'
import { api, pluck } from '#tests/api'
import { DateTime } from 'luxon'
import Message from '#models/mail/message'
import { blankMessage, freshMail, localUser, person, send } from '#tests/email_helpers'

/** Reads the whole feed from a cursor, as the apps do. */
async function readFeed(client: any, cursor: string | null) {
  const messages: any[] = []
  let last: any
  do {
    const response = await api(client).get('/api/mail/search/changes', cursor ? { cursor } : {})
    response.assertStatus(200)
    last = response.body()
    messages.push(...last.messages)
    cursor = last.cursor
  } while (last.more)
  return { messages, cursor, count: last.count, idSum: last.idSum }
}

test.group('Search feed for the apps', (group) => {
  freshMail(group)

  test('sends your mail with what it is found by, a page at a time; a bad cursor starts over', async ({
    client,
    assert,
  }) => {
    const user = await localUser()
    await send(client, {
      to: 'Grace <grace@navy.example>',
      cc: 'carol@example.org',
      subject: 'Plans',
      body: 'Meet at the café at noon.',
    })
    // More than one page.
    const now = DateTime.now()
    await Message.createMany(
      Array.from({ length: 205 }, (_, i) => ({
        ...blankMessage(),
        userId: user.id,
        folder: 'archive' as const,
        subject: `Old ${i}`,
        textBody: 'x'.repeat(i === 0 ? 30_000 : 10),
        date: now.minus({ days: i }),
      }))
    )

    const first = await api(client).get('/api/mail/search/changes')
    assert.isTrue(first.body().more)
    assert.lengthOf(first.body().messages, 200)

    const feed = await readFeed(client, null)
    const ids = new Set(feed.messages.map((m) => m.id))
    assert.equal(ids.size, 206)
    assert.equal(feed.count, 206)
    assert.equal(
      feed.idSum,
      [...ids].reduce((a: number, b: number) => a + b, 0)
    )

    const sent = feed.messages.find((m) => m.subject === 'Plans')
    assert.equal(sent.folder, 'sent')
    assert.equal(sent.text.trim(), 'Meet at the café at noon.')
    assert.deepEqual(sent.cc, [{ name: '', address: 'carol@example.org' }])
    assert.deepEqual(sent.to, [{ name: 'Grace', address: 'grace@navy.example' }])
    // Text is cut at 20,000 characters.
    assert.lengthOf(feed.messages.find((m) => m.subject === 'Old 0').text, 20_000)

    // Another user's mail isn't in the feed, and a bad cursor starts over.
    const other = await person('x@example.com')
    await Message.create({ ...blankMessage(), userId: other.id, subject: 'Not yours' })
    await send(client, { to: 'ada@example.com', subject: 'Mine' })
    const secondFeed = await readFeed(client, 'not-a-cursor')
    assert.notInclude(pluck(secondFeed.messages, 'subject'), 'Not yours')
    assert.include(pluck(secondFeed.messages, 'subject'), 'Mine')
  })

  test('the next sync sends only what changed since, and the ids show what went', async ({
    client,
    assert,
  }) => {
    await localUser()
    await send(client, { to: 'ada@example.com', subject: 'First' })
    await send(client, { to: 'ada@example.com', subject: 'Second' })
    const before = await readFeed(client, null)

    // A sync starts a moment before the last change it saw, then moves on.
    const ago = DateTime.now().minus({ minutes: 5 })
    await Message.query().update({ updatedAt: ago.toSQL({ includeOffset: false }) })
    const start = await readFeed(client, null)
    const cursor = start.cursor

    const inbox = await api(client).get('/api/mail/messages', { folder: 'inbox' })
    const target = inbox.body().messages.find((m: any) => m.subject === 'First')
    await api(client).patch(`/api/mail/messages/${target.id}`, { isStarred: true })

    const after = await readFeed(client, cursor)
    const changed = after.messages.find((m) => m.id === target.id)
    assert.isTrue(changed.isStarred)

    // Only the latest change is sent again (the overlap), not older mail.
    const again = await readFeed(client, after.cursor)
    assert.deepEqual(pluck(again.messages, 'id'), [target.id])

    // Deleted for good: the count and the ids say so.
    await api(client).delete(`/api/mail/messages/${target.id}`)
    await api(client).delete(`/api/mail/messages/${target.id}`)
    const gone = await readFeed(client, after.cursor)
    assert.equal(gone.count, before.count - 1)
    const idsResponse = await api(client).get('/api/mail/search/ids')
    const { ids } = idsResponse.body()
    assert.notInclude(ids, target.id)
    assert.lengthOf(ids, before.count - 1)
  })
})
