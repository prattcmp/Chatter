import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import mail from '@adonisjs/mail/services/main'
import User from '#models/user'
import { TestBrowser } from '#tests/chat_helpers'
import { overrideConfig, resetDatabase } from '#tests/helpers'

const HOUR = 3600
const DAY = 24 * HOUR

const person = (name: string) =>
  User.create({
    email: `${name.toLowerCase()}@example.com`,
    fullName: name,
    emailVerifiedAt: DateTime.now(),
  })

const browserOf = async (client: ApiClient, name: string) =>
  TestBrowser.open(client, await person(name))

const to = (name: string) => {
  const address = `${name.toLowerCase()}@example.com`
  return { address, label: address }
}

/** Ada's chat with the others, after everyone has written. */
async function chatOf(ada: TestBrowser, ...others: [string, TestBrowser][]) {
  const id = await ada.chat.start(
    others.map(([name]) => to(name)),
    null,
    'Hello'
  )
  for (const [name, browser] of others) {
    await browser.chat.catchUp()
    await browser.chat.send(id, `${name} here`)
  }
  for (const browser of [ada, ...others.map(([, b]) => b)]) await browser.chat.catchUp()
  return id
}

const selfIn = (browser: TestBrowser, id: string) => browser.chat.record(id).selfId
const refOf = (browser: TestBrowser, id: string, body: string) =>
  browser.chat.messages(id).find((m) => m.payload.body === body)!.payload.ref
/** Whether `text` is anywhere in storage. Use texts with a space, which base64 never has. */
const stored = (browser: TestBrowser, text: string) =>
  [...browser.store.data.values()].some((value) => value.includes(text))
const sends = (browser: TestBrowser) =>
  browser.requests.filter((r) => ['mailbox/send', 'door/invite'].includes(r.operation)).length

const realNow = Date.now
/** Moves the clock ahead of the real one. Messages are still sent at the real time. */
const later = (seconds: number) => {
  Date.now = () => realNow() + seconds * 1000
}

test.group('Disappearing messages', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })
  group.each.teardown(() => {
    Date.now = realNow
  })
  group.each.timeout(30_000)

  test('the message, then the chat, then the default decides', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    await person('Grace')
    const id = await ada.chat.start([to('Grace')], null, 'kept')
    await ada.chat.setDefaultRetention(DAY)
    await ada.chat.send(id, 'default')
    await ada.chat.setRetention(id, HOUR)
    await ada.chat.send(id, 'chat')
    await ada.chat.send(id, 'message', undefined, 60)
    await ada.chat.send(id, 'message off', undefined, null)
    await ada.chat.setRetention(id, null)
    await ada.chat.send(id, 'chat off')
    await ada.chat.setRetention(id, undefined)
    await ada.reload()
    await ada.chat.send(id, 'default again')

    const ttls = ada.chat.messages(id).map((m) => [m.payload.body, m.payload.ttl])
    assert.deepEqual(Object.fromEntries(ttls), {
      'kept': null,
      'default': DAY,
      'chat': HOUR,
      'message': 60,
      'message off': null,
      'chat off': null,
      'default again': DAY,
    })

    const draft = await ada.chat.start([to('Grace')], 'Ace', 'first', {
      retention: 60,
      chatRetention: HOUR,
    })
    assert.equal(ada.chat.messages(draft)[0].payload.ttl, 60)
    assert.equal(ada.chat.retention(draft), HOUR)
  })

  test('an expired message is erased everywhere, also offline', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await chatOf(ada, ['Grace', grace])
    await ada.chat.send(id, 'burn after reading', undefined, 60)
    await grace.chat.catchUp()
    assert.include(grace.transcript(id), 'Ada: burn after reading')
    assert.isTrue(stored(grace, 'burn after reading'))
    assert.approximately(grace.chat.nextExpiry()! - realNow(), 60_000, 20_000)

    later(61)
    assert.notInclude(grace.transcript(id), 'Ada: burn after reading')
    grace.offline = true
    await grace.chat.eraseExpired()
    assert.isFalse(stored(grace, 'burn after reading'))
    assert.isNull(grace.chat.nextExpiry())

    // Once online, the copy in her vault goes too: a new browser never sees it.
    grace.offline = false
    await grace.reload()
    const second = await TestBrowser.open(client, grace.device.user, grace)
    assert.isFalse(stored(second, 'burn after reading'))
    assert.deepEqual(second.transcript(id), grace.transcript(id))
    await ada.chat.catchUp()
    assert.isFalse(stored(ada, 'burn after reading'))
    assert.deepEqual(ada.transcript(id), ['me: Hello', 'Grace: Grace here'])
  })

  test('more expired messages than fit in one request', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await chatOf(ada, ['Grace', grace])
    for (let i = 0; i < 105; i++) await ada.chat.send(id, `secret ${i}`, undefined, HOUR)
    later(HOUR + 1)
    ada.requests.length = 0
    await ada.chat.eraseExpired()
    assert.lengthOf(
      ada.requests.filter((r) => r.operation === 'vault/write'),
      2
    )
    const second = await TestBrowser.open(client, ada.device.user, ada)
    assert.isFalse(stored(second, 'secret '))
  }).timeout(60_000)

  test('a message opened too late is never shown', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await chatOf(ada, ['Grace', grace])
    await ada.chat.send(id, 'too late', undefined, 60)
    await grace.chat.markRead(id)
    later(61)
    await grace.chat.catchUp()
    assert.notInclude(grace.transcript(id), 'Ada: too late')
    assert.isFalse(stored(grace, 'too late'))
    assert.isFalse(grace.chat.list()[0].unread)
  })

  test('deleting your own message deletes it for everyone', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const alan = await browserOf(client, 'Alan')
    const id = await chatOf(ada, ['Grace', grace], ['Alan', alan])
    const second = await TestBrowser.open(client, ada.device.user, ada)
    await second.chat.catchUp()
    await ada.chat.send(id, 'oops, wrong chat')
    for (const b of [grace, alan, second]) {
      await b.chat.catchUp()
      assert.isTrue(stored(b, 'oops, wrong chat'))
    }

    // From another browser than the one that sent it.
    await second.chat.deleteMessage(id, selfIn(ada, id), refOf(ada, id, 'oops, wrong chat'))
    for (const b of [ada, grace, alan, second]) {
      await b.chat.catchUp()
      assert.isFalse(stored(b, 'oops, wrong chat'))
      assert.notInclude(b.transcript(id).join(), 'oops, wrong chat')
      assert.include(b.transcript(id).join(), 'Hello')
    }
  })

  test("deleting someone else's message deletes only your copies", async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await chatOf(ada, ['Grace', grace])
    const second = await TestBrowser.open(client, grace.device.user, grace)
    await second.chat.catchUp()
    assert.include(second.transcript(id), 'Ada: Hello')

    const before = sends(grace)
    await grace.chat.deleteMessage(id, selfIn(ada, id), refOf(grace, id, 'Hello'))
    assert.equal(sends(grace), before)
    for (const b of [grace, second]) {
      await b.chat.catchUp()
      assert.deepEqual(b.transcript(id), ['me: Grace here'])
    }
    await ada.chat.catchUp()
    assert.deepEqual(ada.transcript(id), ['me: Hello', 'Grace: Grace here'])

    // A new browser of Grace's asks Ada for what it missed. That isn't this.
    const third = await TestBrowser.open(client, grace.device.user, grace)
    for (const b of [third, ada, third]) await b.chat.catchUp()
    assert.deepEqual(third.transcript(id), ['me: Grace here'])
  })

  test("nobody can delete someone else's message or change how long it lasts", async ({
    client,
    assert,
  }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const alan = await browserOf(client, 'Alan')
    const id = await chatOf(ada, ['Grace', grace], ['Alan', alan])
    const ref = refOf(grace, id, 'Hello')

    // A modified client skips the checks in deleteMessage().
    const modified = grace.chat as any
    await modified.sendPayload(id, modified.payload(id, 'delete', ref))
    await modified.deliver(id, modified.payload(id, 'text', 'rewritten', ref, 60))
    // Nor can a sender change their own afterwards.
    const ours = ada.chat as any
    await ours.deliver(id, ours.payload(id, 'text', 'Hello', ref, 60))

    for (const b of [ada, alan]) {
      await b.chat.catchUp()
      const hello = b.chat.messages(id).find((m) => m.memberId === selfIn(ada, id))!
      assert.equal(hello.payload.body, 'Hello')
      assert.isNull(hello.payload.ttl)
    }
  })

  test('a delete that overtakes its message still works', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await chatOf(ada, ['Grace', grace])
    const ours = ada.chat as any
    const text = ours.payload(id, 'text', 'overtaken by its delete')
    await ada.chat.deleteMessage(id, selfIn(ada, id), text.ref)
    await grace.chat.catchUp()
    await ours.deliver(id, text)
    await grace.chat.catchUp()
    assert.isFalse(stored(grace, 'overtaken by its delete'))
    assert.notInclude(grace.transcript(id), 'Ada: overtaken')
  })

  test('someone who has not replied also loses a deleted message', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await ada.chat.start([to('Grace')], null, 'first')
    await ada.chat.send(id, 'second')
    await grace.chat.catchUp()
    assert.deepEqual(grace.transcript(id), ['Ada: first', 'Ada: second'])
    await ada.chat.deleteMessage(id, selfIn(ada, id), refOf(ada, id, 'first'))
    await grace.chat.catchUp()
    assert.deepEqual(grace.transcript(id), ['Ada: second'])
  })

  test('names and replies still work once everything is gone', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await ada.chat.start([to('Grace'), to('Alan')], null, 'a brief one', {
      retention: 60,
    })
    await grace.chat.catchUp()
    later(61)
    await grace.chat.catchUp()
    await ada.chat.catchUp()
    assert.deepEqual(grace.transcript(id), [])
    assert.equal(grace.chat.people(id)[0].name, 'Ada')
    assert.lengthOf(grace.chat.contacts(), 1)

    // Alan signs up after it expired: he gets the chat, not the message.
    const alan = await browserOf(client, 'Alan')
    later(11 * 60)
    await ada.chat.catchUp()
    await alan.chat.catchUp()
    assert.deepEqual(alan.transcript(id), [])
    assert.isFalse(stored(alan, 'a brief one'))
    assert.equal(alan.chat.people(id)[0].name, 'Ada')
    assert.isFalse(alan.chat.list()[0].unread)

    await grace.chat.send(id, 'Still here')
    await ada.chat.catchUp()
    assert.deepEqual(ada.transcript(id), ['Grace: Still here'])
  })

  test('a message that expires before it goes out is never sent', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await chatOf(ada, ['Grace', grace])
    const ours = ada.chat as any
    const { readBoard } = ours
    ours.readBoard = async () => {
      throw new TypeError('offline')
    }
    await assert.rejects(() => ada.chat.send(id, 'never sent', undefined, 60))
    ours.readBoard = readBoard
    assert.lengthOf(await ada.chat.unsent(), 1)
    later(61)
    const before = sends(ada)
    await ada.chat.catchUp()
    assert.lengthOf(await ada.chat.unsent(), 0)
    assert.equal(sends(ada), before)
  })
})
