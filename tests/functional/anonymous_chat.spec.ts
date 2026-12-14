import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import User from '#models/user'
import { chatKeys, newRef } from '#shared/chat/protocol'
import { fromB64 } from '#shared/e2ee/bytes'
import { PREKEY_ROTATION_MS } from '#shared/e2ee/keys'
import { FREE_BOARD_ENTRIES } from '#services/mailbox_service'
import { TestBrowser } from '#tests/chat_helpers'
import { overrideConfig, resetDatabase } from '#tests/helpers'

const person = (name: string) =>
  User.create({
    email: `${name.toLowerCase()}@example.com`,
    fullName: `${name} Full`,
    emailVerifiedAt: DateTime.now(),
  })

const browserOf = async (client: ApiClient, name: string) =>
  TestBrowser.open(client, await person(name))

const to = (name: string) => {
  const address = `${name.toLowerCase()}@example.com`
  return { address, label: address }
}

test.group('Anonymous chat', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('a first message arrives while its sender is away, and replies flow', async ({
    client,
    assert,
  }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await ada.chat.start([to('Grace')], null, 'Hello')
    assert.equal(ada.chat.people(id)[0].name, 'grace@example.com')
    const keysLeft = async (browser: TestBrowser) => {
      const { secrets } = (await browser.store.get<any>(`local/${id}`))!
      return [Object.keys(secrets.opks).length, Object.keys(secrets.pqOpks).length]
    }
    assert.deepEqual(await keysLeft(ada), [6, 6])

    await grace.chat.catchUp()
    assert.deepEqual(grace.transcript(id), ['Ada Full: Hello'])
    assert.isTrue(grace.chat.list()[0].unread)
    // Message requests are open by default: no request to accept.
    assert.isUndefined(grace.chat.record(id).request)

    // Reading it tells Ada nothing: Grace may not even have an account.
    await ada.chat.catchUp()
    assert.isFalse(ada.chat.people(id)[0].joined)
    await ada.chat.send(id, 'Are you there?')
    await grace.chat.catchUp()
    assert.deepEqual(grace.transcript(id), ['Ada Full: Hello', 'Ada Full: Are you there?'])

    // Each first message uses up one of the other side's keys.
    await grace.chat.send(id, 'Hi Ada')
    assert.lengthOf(await db.from('mailbox_prekeys'), 11)
    await ada.chat.catchUp()
    assert.deepEqual(await keysLeft(ada), [5, 5])
    await ada.chat.send(id, 'Great')
    await grace.chat.catchUp()
    await grace.reload()
    const expected = (a: string, g: string) => [
      `${a}: Hello`,
      `${a}: Are you there?`,
      `${g}: Hi Ada`,
      `${a}: Great`,
    ]
    assert.deepEqual(ada.transcript(id), expected('me', 'Grace Full'))
    assert.deepEqual(grace.transcript(id), expected('Ada Full', 'me'))
    const [adas] = await ada.chat.safetyNumbers(id)
    const [graces] = await grace.chat.safetyNumbers(id)
    assert.equal(adas.number, graces.number)

    // Running low gets topped up.
    await db.from('mailbox_prekeys').delete()
    await ada.chat.catchUp()
    assert.lengthOf(await db.from('mailbox_prekeys'), 6)
  })

  test('two chats with the same person look like two people', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const open = await ada.chat.start([to('Grace')], null, 'From Ada')
    const secret = await ada.chat.start([to('Grace')], 'Ace', 'From Ace')
    for (const id of [open, secret]) {
      await grace.chat.catchUp()
      await grace.chat.send(id, 'Hi there')
      await ada.chat.catchUp()
      await ada.chat.send(id, 'Once again')
      await grace.chat.catchUp()
    }
    assert.equal(grace.chat.people(open)[0].name, 'Ada Full')
    assert.equal(grace.chat.people(secret)[0].name, 'Ace')

    // Nothing Grace holds about one chat turns up in the other.
    const strings = (value: unknown, found = new Set<string>()) => {
      JSON.stringify(value, (_, v) => {
        if (typeof v === 'string' && v.length >= 16) found.add(v)
        return v
      })
      return found
    }
    const known = async (id: string) => {
      const { charter, pins } = grace.chat.record(id)
      const { box, secrets, ...local } = (await grace.store.get<any>(`local/${id}`))!
      const member = local.members.filter((m: any) => m.memberId === charter.creator.memberId)
      const theirs = grace.chat.messages(id).filter((m) => m.memberId === charter.creator.memberId)
      return strings([
        charter,
        pins,
        member,
        local.peers,
        theirs.map((m) => ({ ...m.payload, sentAt: '' })),
      ])
    }
    const [a, b] = [await known(open), await known(secret)]
    assert.isAbove(a.size, 10)
    assert.deepEqual(
      [...a].filter((s) => b.has(s)),
      []
    )

    // Only Ada is suggested, and her address finds neither chat.
    assert.deepEqual(
      grace.chat.contacts().map((c) => c.label),
      ['Ada Full']
    )
    assert.isNull(grace.chat.find([to('Ada')]))
    assert.equal(ada.chat.find([to('Grace')]), open)
    const card = grace.chat.contacts()[0]
    assert.equal(grace.chat.find([card]), open)

    // Names, texts and addresses never reach the server in the clear.
    // (Texts with a space or quotes, which base64 never has.)
    const sent = [...ada.requests, ...grace.requests]
    const bodies = sent.filter((r) => !r.operation.startsWith('door/'))
    assert.notMatch(
      JSON.stringify(sent),
      /From Ada|From Ace|Hi there|Once again|"Ace"|Ada Full|Grace Full/
    )
    assert.notMatch(JSON.stringify(bodies), /example\.com/)
  }).timeout(60_000)

  test('a new name arrives with the next message, and leaves no record', async ({
    client,
    assert,
  }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await ada.chat.start([to('Grace')], null, 'One')
    await grace.chat.catchUp()
    await grace.chat.rename(id, 'Gigi')
    await ada.chat.catchUp()
    assert.equal(ada.chat.people(id)[0].name, 'grace@example.com')
    await grace.chat.send(id, 'Two')
    await ada.chat.catchUp()
    assert.deepEqual(ada.transcript(id), ['me: One', 'Gigi: Two'])
    assert.lengthOf(ada.chat.contacts(), 0)

    // Nothing is sent: Grace sees it once Ada writes again, on every message.
    assert.lengthOf(grace.chat.contacts(), 1)
    await ada.chat.rename(id, 'Zed')
    await grace.chat.catchUp()
    assert.equal(grace.chat.people(id)[0].name, 'Ada Full')
    await ada.chat.send(id, 'Three')
    await grace.chat.catchUp()
    assert.deepEqual(grace.transcript(id), ['Zed: One', 'me: Two', 'Zed: Three'])
    assert.lengthOf(grace.chat.contacts(), 0)

    await ada.chat.rename(id, null)
    await ada.chat.send(id, 'Four')
    await grace.chat.catchUp()
    assert.equal(grace.chat.people(id)[0].name, 'Ada Full')
    for (const browser of [ada, grace]) {
      assert.isFalse(browser.chat.messages(id).some((m) => m.payload.type === 'name'))
    }
  })

  test('someone who signs up later gets the messages', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const id = await ada.chat.start([to('Grace')], null, 'Join me')
    await ada.chat.send(id, 'Please')

    const grace = await browserOf(client, 'Grace')
    await grace.chat.catchUp()
    assert.lengthOf(grace.chat.list(), 0)
    ada.offset = 31_000 // the next look for people who haven't joined
    await ada.chat.sendPending()
    await grace.chat.catchUp()
    assert.deepEqual(grace.transcript(id), ['Ada Full: Join me', 'Ada Full: Please'])
  })

  test("people who haven't joined are looked for often at first, then less, then not", async ({
    client,
    assert,
  }) => {
    const ada = await browserOf(client, 'Ada')
    const id = await ada.chat.start([to('Grace')], null, 'Join me')
    const lookups = () => ada.requests.filter((r) => r.operation === 'door/lookup').length
    const MIN = 60_000
    const HOUR = 60 * MIN
    const DAY = 24 * HOUR
    let seen = lookups()
    /** Whether `sendPending` at this time looked again. */
    const looksAt = async (offset: number) => {
      ada.offset = offset
      await ada.chat.sendPending()
      const looked = lookups() > seen
      seen = lookups()
      return looked
    }

    assert.isFalse(await looksAt(10_000)) // just looked, when the chat started
    await ada.reload()
    assert.isFalse(await looksAt(20_000)) // a reload doesn't start over
    assert.isTrue(await looksAt(31_000)) // every 30s for 5 minutes
    assert.isFalse(await looksAt(50_000))
    assert.isTrue(await looksAt(10 * MIN)) // then every minute
    assert.isFalse(await looksAt(10 * MIN + 30_000))
    assert.isTrue(await looksAt(45 * MIN)) // every 10 minutes
    assert.isFalse(await looksAt(50 * MIN))
    assert.isTrue(await looksAt(2 * DAY)) // every 6 hours after a day
    assert.isFalse(await looksAt(2 * DAY + HOUR))
    assert.isTrue(await looksAt(20 * DAY)) // daily after a week
    assert.isFalse(await looksAt(31 * DAY)) // and never after 30 days
    assert.isNull(await ada.chat.nextRetry())

    // Writing again looks at once, and starts over.
    await ada.chat.send(id, 'Still there?')
    assert.isAbove(lookups(), seen)
    seen = lookups()
    assert.isFalse(await looksAt(31 * DAY + 10_000))
    assert.isTrue(await looksAt(31 * DAY + 31_000))
  })

  test('nextRetry says when there is something to send, and when there is not', async ({
    client,
    assert,
  }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await ada.chat.start([to('Grace')], null, 'Hi')
    // Grace hasn't written back, so she may not have joined: look again in 30s.
    const next = await ada.chat.nextRetry()
    assert.closeTo(next! - Date.now(), 30_000, 5_000)

    // Saved, but the connection drops before it goes out.
    const real = ada.anonymous
    ada.anonymous = async (operation, body) => {
      // She hasn't joined, so it goes to her front door.
      if (operation === 'door/invite') throw new TypeError('offline')
      return real(operation, body)
    }
    await ada.reload()
    await assert.rejects(() => ada.chat.send(id, 'Offline'))
    const unsent = await ada.chat.nextRetry()
    assert.closeTo(unsent! - Date.now(), 0, 2_000) // something unsent: now
    ada.anonymous = real
    await ada.reload()

    await ada.chat.sendPending()
    await grace.chat.catchUp()
    await grace.chat.send(id, 'Hello')
    await ada.chat.catchUp()
    assert.isNull(await ada.chat.nextRetry()) // she's joined, nothing waits
  })

  test('running out of passes skips a look, without failing the send', async ({
    client,
    assert,
  }) => {
    const ada = await browserOf(client, 'Ada')
    await ada.chat.start([to('Grace')], null, 'Join me')
    await ada.store.put('passes', [])
    await db.from('pass_allowances').where('user_id', ada.device.user.id).update({ issued: 10_000 })
    ada.offset = 31_000
    await ada.chat.sendPending()
    // Tried again at the next slot, not at once.
    const next = await ada.chat.nextRetry()
    assert.isAbove(next!, Date.now() + 31_000)
  })

  test("an invitation the server hands back again isn't opened twice", async ({
    client,
    assert,
  }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await ada.chat.start([to('Grace')], null, 'Hello')
    const [sent] = await db.from('chat_invitations').whereNot('body', '')
    assert.deepEqual(await grace.chat.receiveInvitations(), [id])

    await db
      .from('chat_invitations')
      .where('id', sent.id)
      .update({ recipient_device_id: sent.recipient_device_id, body: sent.body })
    assert.deepEqual(await grace.chat.receiveInvitations(), [])
  })

  test('mailboxes get new signed prekeys every month', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await ada.chat.start([to('Grace')], null, 'Hello')
    await grace.chat.catchUp()
    await grace.chat.send(id, 'Hi')
    const local = async () => (await grace.store.get<any>(`local/${id}`))!
    const { box: mine } = await local()
    const box = mine.id
    const bundleNow = async () => {
      const row = await db.from('mailboxes').where('id', box).first()
      return JSON.parse(row.bundle)
    }
    const before = await bundleNow()

    await grace.chat.catchUp()
    assert.deepEqual(await bundleNow(), before)

    grace.offset = PREKEY_ROTATION_MS
    await grace.chat.catchUp()
    const after = await bundleNow()
    assert.notEqual(after.spk.id, before.spk.id)
    assert.notEqual(after.pqLastResort.id, before.pqLastResort.id)
    const rotated = await local()
    assert.isUndefined(rotated.unsentBundle)
    assert.lengthOf(rotated.secrets.previous, 1)

    // A browser that starts a session now uses the new keys, and Grace opens it.
    await db.from('mailbox_prekeys').where('mailbox_id', box).delete()
    const phone = await TestBrowser.open(client, ada.device.user, ada)
    await phone.chat.catchUp()
    await phone.chat.send(id, 'From my phone')
    await grace.chat.catchUp()
    assert.include(grace.transcript(id), 'Ada Full: From my phone')
  }).timeout(60_000)

  test('group members reach each other without sharing addresses', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const linus = await browserOf(client, 'Linus')
    const id = await ada.chat.start([to('Grace'), to('Linus')], null, 'Hi both')
    await grace.chat.catchUp()
    await grace.chat.send(id, 'Grace here')

    // Linus joins later and still gets what Grace wrote before.
    await linus.chat.catchUp()
    assert.deepEqual(linus.transcript(id), ['Ada Full: Hi both'])
    await linus.chat.send(id, 'Linus here')
    await grace.chat.catchUp()
    await ada.chat.catchUp()
    await linus.chat.catchUp()
    assert.sameMembers(linus.transcript(id), [
      'Ada Full: Hi both',
      'Grace Full: Grace here',
      'me: Linus here',
    ])
    assert.include(grace.transcript(id), 'Linus Full: Linus here')
    const known = [...linus.store.data.values()].join('')
    assert.notInclude(known, 'grace@example.com')
  }).timeout(60_000)

  test('a busy board asks for a pass, and the client pays it (L-E)', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await ada.chat.start([to('Grace')], null, 'Hello')
    const { boardId } = chatKeys(fromB64(ada.chat.record(id).secret))
    await db.table('chat_board_entries').multiInsert(
      Array.from({ length: FREE_BOARD_ENTRIES }, () => ({
        board_id: boardId,
        ref: newRef(),
        body: 'x',
      }))
    )

    // Grace joins by replying, past the free entries.
    await grace.chat.catchUp()
    await grace.chat.send(id, 'Hi')
    const posts = grace.requests.filter((r) => r.operation === 'board/post')
    assert.isTrue(posts.some((r) => r.body.pass))
    await ada.chat.catchUp()
    assert.isTrue(ada.chat.people(id)[0].joined)
  }).timeout(60_000)

  test('turning cards off drops the ones every browser kept (L-G)', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const phone = await TestBrowser.open(client, ada.device.user, ada)
    await ada.chat.catchUp()
    await phone.chat.catchUp()
    const kept = await phone.store.get<string[]>('cards')
    assert.isNotEmpty(kept)

    await ada.chat.turnOffCards()
    await phone.chat.catchUp()
    assert.equal(await phone.store.get<number>('cardVersion'), 1)
    const fresh = (await phone.store.get<string[]>('cards'))!
    assert.isNotEmpty(fresh)
    assert.notIncludeMembers(fresh, kept!)
  }).timeout(60_000)

  test('a second browser gets the chats, and both keep up', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await ada.chat.start([to('Grace')], 'Ace', 'One')
    await grace.chat.catchUp()
    await grace.chat.send(id, 'Two')
    await ada.chat.catchUp()

    const phone = await TestBrowser.open(client, ada.device.user, ada)
    await phone.chat.catchUp()
    assert.deepEqual(phone.transcript(id), ['me: One', 'Grace Full: Two'])
    await phone.chat.send(id, 'Three')
    await grace.chat.catchUp()
    assert.deepEqual(grace.transcript(id), ['Ace: One', 'me: Two', 'Ace: Three'])

    // A browser that signed out gets nothing more.
    const before = ada.requests.length
    await ada.chat.leaveBrowser()
    assert.isAbove(ada.requests.length, before)
    await grace.chat.send(id, 'Four')
    await phone.chat.catchUp()
    assert.include(phone.transcript(id), 'Grace Full: Four')
  }).timeout(60_000)

  test('a message written offline goes out once, later', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await ada.chat.start([to('Grace')], null, 'One')
    await grace.chat.catchUp()
    await grace.chat.send(id, 'Two')
    await ada.chat.catchUp()

    // The connection drops right after the server got the message.
    const real = ada.anonymous
    const ref = newRef()
    let dropped = false
    ada.anonymous = async (operation, body) => {
      const result = await real(operation, body)
      if (operation === 'mailbox/send' && !dropped) {
        dropped = true
        throw new TypeError('offline')
      }
      return result as never
    }
    await ada.reload()
    await assert.rejects(() => ada.chat.send(id, 'Three', ref))
    assert.deepEqual(await ada.chat.unsent(), [ref])
    await ada.reload()
    // Only sending, as when someone leaves the app: nothing is read.
    const before = ada.requests.length
    await ada.chat.sendPending()
    assert.deepEqual(await ada.chat.unsent(), [])
    const used = ada.requests.slice(before).map((r) => r.operation)
    assert.notInclude(used, 'mailbox/read')
    assert.notInclude(used, 'vault/read')
    await grace.chat.catchUp()
    assert.deepEqual(grace.transcript(id), ['Ada Full: One', 'me: Two', 'Ada Full: Three'])
  })

  test("nonsense in a mailbox doesn't block it", async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await ada.chat.start([to('Grace')], null, 'One')
    await grace.chat.catchUp()
    await grace.chat.send(id, 'Two')
    await ada.chat.catchUp()
    const { box } = (await ada.store.get<any>(`local/${id}`))!
    for (const body of ['null', '{', '[]', '{"v":1}', '{"v":1,"header":"AAAA","body":"AAAA"}']) {
      await grace.anonymous('mailbox/send', {
        messages: [{ id: box.id, send: box.send, ref: newRef(), body }],
      })
    }
    await grace.chat.send(id, 'Still here')
    await ada.chat.catchUp()
    assert.include(ada.transcript(id), 'Grace Full: Still here')
    assert.lengthOf(await db.from('mailbox_messages').where('mailbox_id', box.id), 0)
  })

  test('two tabs of one browser take turns safely', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await ada.chat.start([to('Grace')], null, '0')
    await grace.chat.catchUp()
    const first = grace.chat
    await grace.reload()
    const second = grace.chat
    const lock = <T>(work: () => Promise<T>) => work()
    for (const [i, tab] of [first, second, first, second].entries()) {
      await tab.exclusive(lock, () => tab.send(id, `g${i}`))
      await ada.chat.catchUp()
      await ada.chat.send(id, `a${i}`)
      await tab.exclusive(lock, () => tab.catchUp())
    }
    const texts = ada.chat.messages(id).map((m) => m.payload.body)
    assert.deepEqual(texts, ['0', 'g0', 'a0', 'g1', 'a1', 'g2', 'a2', 'g3', 'a3'])
    assert.lengthOf(second.messages(id), 9)
  }).timeout(60_000)
})
