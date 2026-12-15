import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import PushRegistration from '#models/push_registration'
import User from '#models/user'
import PushService, { NEW_MESSAGE } from '#services/push_service'
import { PEEK_B64_LENGTH, openPeek } from '#shared/chat/protocol'
import { fromB64 } from '#shared/e2ee/bytes'
import { TestBrowser } from '#tests/chat_helpers'
import { settle } from '#tests/e2ee_helpers'
import { overrideConfig, resetDatabase } from '#tests/helpers'

const PHONE = 'ab'.repeat(32)
const to = (address: string) => ({ address, label: address })

/** Ada (on a phone and a laptop) and Grace, who have both written. */
async function conversation(client: ApiClient) {
  const person = (email: string, fullName: string) =>
    User.create({ email, fullName, emailVerifiedAt: DateTime.now() })
  const user = await person('ada@example.com', 'Ada')
  const phone = await TestBrowser.open(client, user)
  const grace = await TestBrowser.open(client, await person('grace@example.com', 'Grace'))
  const id = await phone.chat.start([to('grace@example.com')], null, 'Hello')
  await grace.chat.catchUp()
  await grace.chat.send(id, 'Hi')
  await phone.chat.catchUp()
  const laptop = await TestBrowser.open(client, user, phone)
  await laptop.chat.catchUp()
  await grace.chat.catchUp()
  await phone.chat.catchUp()
  await PushRegistration.create({ userId: user.id, apnsToken: PHONE })
  return { user, phone, laptop, grace, id }
}

const links = () => db.from('mailbox_pushes')
const pause = () => new Promise((resolve) => setTimeout(resolve, 100))

test.group('Chat notifications', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('on by default once the phone has a token, until turned off', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { phone, laptop, grace, id } = await conversation(client)
    const push = PushService.fake()
    cleanup(push.restore)

    // On, but the server doesn't know the phone until it gets a token.
    assert.equal(await phone.chat.notifications(id), 'on')
    assert.equal(await laptop.chat.notifications(id), 'on')
    await grace.chat.send(id, 'Not yet')
    await pause()
    assert.lengthOf(push.notified, 0)

    assert.deepEqual(await phone.chat.unnotified(PHONE), [id])
    await phone.chat.refreshNotifications(PHONE)
    assert.deepEqual(await phone.chat.unnotified(PHONE), [])
    await grace.chat.send(id, 'Now')
    assert.isTrue(await settle(() => push.notified.length === 1))
    assert.deepEqual(push.notified, [PHONE])

    // A name change (sends nothing), and her own message from the laptop.
    await grace.chat.rename(id, 'G')
    await laptop.chat.send(id, 'From my laptop')
    await pause()
    assert.lengthOf(push.notified, 1)
    await phone.chat.catchUp()
    assert.include(phone.transcript(id), 'me: From my laptop')

    // Off still reaches the server after the app restarts.
    await phone.reload()
    await phone.chat.setNotifications(id, null)
    assert.equal(await phone.chat.notifications(id), 'off')
    assert.lengthOf(await links(), 0)
    await grace.chat.send(id, 'Quiet')
    await pause()
    assert.lengthOf(push.notified, 1)
  })

  test('a notification leads to its chat, and only on that phone', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { phone, laptop, grace, id } = await conversation(client)
    const push = PushService.fake()
    cleanup(push.restore)

    await phone.chat.setNotifications(id, PHONE)
    await grace.chat.send(id, 'Open me')
    assert.isTrue(await settle(() => push.sent.length === 1))

    const { ref, ring, aps } = push.sent[0].payload
    // "New message" unless the phone's notification extension fills it in.
    assert.deepEqual(aps, { ...NEW_MESSAGE.aps, 'mutable-content': 1 })
    assert.equal(await phone.chat.chatForRing(ref!, ring!), id)
    assert.isNull(await laptop.chat.chatForRing(ref!, ring!))
    assert.isNull(await phone.chat.chatForRing(ref!, 'x'.repeat(43)))

    // A second message gets values that have nothing in common with the first.
    await grace.chat.send(id, 'Again')
    assert.isTrue(await settle(() => push.sent.length === 2))
    assert.notEqual(push.sent[1].payload.ref, ref)
    assert.notEqual(push.sent[1].payload.ring, ring)
  })

  test('declining tells the server nothing', async ({ client, assert }) => {
    const { phone, id } = await conversation(client)
    await phone.chat.setNotifications(id, null)
    await phone.reload()
    assert.equal(await phone.chat.notifications(id), 'off')
    await phone.chat.refreshNotifications(PHONE)
    assert.isFalse(phone.requests.some((r) => r.operation === 'mailbox/notify'))
  })

  test('every message carries a ring, and none repeats, so none stands out', async ({
    client,
    assert,
  }) => {
    const { phone, laptop, grace, id } = await conversation(client)
    await grace.chat.send(id, 'One')
    await grace.chat.send(id, 'Two')
    const sent = [phone, laptop, grace].flatMap((b) =>
      b.requests.filter((r) => r.operation === 'mailbox/send').flatMap((r) => r.body.messages)
    )
    assert.isAbove(sent.length, 3)
    for (const message of sent) assert.match(message.ring, /^[\w-]{43}$/)
    assert.equal(new Set(sent.map((m) => m.ring)).size, sent.length)
    // Previews too: real or random, they're all the same size.
    for (const message of sent) assert.lengthOf(message.peek, PEEK_B64_LENGTH)
    assert.equal(new Set(sent.map((m) => m.peek)).size, sent.length)
  })

  test('only the phone can open the preview, and it shows who and what', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { phone, laptop, grace, id } = await conversation(client)
    const push = PushService.fake()
    cleanup(push.restore)

    await phone.chat.setNotifications(id, PHONE)
    await grace.chat.send(id, 'Lunch at "noon"?')
    assert.isTrue(await settle(() => push.sent.length === 1))
    const { ref, peek } = push.sent[0].payload
    assert.lengthOf(peek!, PEEK_B64_LENGTH)

    // What the extension gets, and what it does with it.
    const [keys] = await phone.chat.previewKeys()
    assert.deepEqual(
      { name: keys.name, text: keys.text },
      { name: true, text: true },
      'both shown by default'
    )
    const graceId = keys.members.find((m) => m.name === 'Grace')!.id
    const identityOf = (memberId: string) => {
      const member = keys.members.find((m) => m.id === memberId)
      return member && fromB64(member.key)
    }
    const opened = await openPeek(keys.secret, keys.box, ref!, peek!, identityOf)
    assert.equal(opened.m, graceId)
    assert.equal(opened.t, 'Lunch at "noon"?')
    const message = phone.chat.messages(id).find((m) => m.payload.ref === opened.r)
    assert.isUndefined(message, "the app hasn't fetched it yet")
    await phone.chat.catchUp()
    assert.equal(
      phone.chat.messages(id).find((m) => m.payload.ref === opened.r)?.payload.body,
      'Lunch at "noon"?'
    )

    // Ada's laptop (her own copy has no preview) can't open it either.
    const [laptopKeys] = await laptop.chat.previewKeys()
    await assert.rejects(() => openPeek(laptopKeys.secret, keys.box, ref!, peek!, identityOf))

    // The server passed it on without keeping it.
    const tables = ['mailbox_messages', 'mailbox_pushes', 'board_entries']
    for (const table of tables) {
      assert.notInclude(JSON.stringify(await db.from(table).catch(() => [])), peek!.slice(0, 40))
    }
  })

  test('what previews show is chosen on the phone, for all chats or one', async ({
    client,
    assert,
  }) => {
    const { phone, grace, id } = await conversation(client)
    const shown = async () => {
      const chats = await phone.chat.previewKeys()
      return chats.map(({ name, text, members }) => ({
        name,
        text,
        names: members.map((m) => m.name ?? null),
      }))
    }

    assert.deepEqual(await shown(), [{ name: true, text: true, names: ['Grace'] }])
    await phone.chat.setPreviewSettings({ name: false, text: true })
    assert.deepEqual(await shown(), [{ name: false, text: true, names: [null] }])
    await phone.chat.setChatPreview(id, { name: true })
    assert.deepEqual(await shown(), [{ name: true, text: true, names: ['Grace'] }])

    // Hiding both leaves the chat's key off the phone altogether.
    await phone.chat.setChatPreview(id, { name: false, text: false })
    assert.deepEqual(await shown(), [])
    await phone.chat.setChatPreview(id, {})
    assert.lengthOf(await shown(), 1)
    await phone.chat.setNotifications(id, null)
    assert.deepEqual(await shown(), [])

    // Kept on this phone only: nothing went to the server for any of it.
    const settingsSent = phone.requests.filter((r) =>
      JSON.stringify(r.body ?? '').includes('preview')
    )
    assert.lengthOf(settingsSent, 0)
    void grace
  })

  test('a mailbox from before previews gets a peek key once, then previews', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { phone, grace, id } = await conversation(client)
    // As it was stored before previews existed.
    const local = (await phone.store.get<Record<string, unknown>>(`local/${id}`))!
    delete local.peek
    await phone.store.put(`local/${id}`, local)
    await phone.reload()
    assert.deepEqual(await phone.chat.previewKeys(), [])

    const push = PushService.fake()
    cleanup(push.restore)
    await phone.chat.setNotifications(id, PHONE)
    const posts = () => phone.requests.filter((r) => r.operation === 'board/post').length
    const before = posts()
    await phone.chat.catchUp()
    await phone.chat.catchUp()
    assert.equal(posts(), before + 1, 'listed once')
    const [keys] = await phone.chat.previewKeys()

    await grace.chat.send(id, 'Can you see this?')
    assert.isTrue(await settle(() => push.sent.length === 1))
    const { ref, peek } = push.sent[0].payload
    const identityOf = (memberId: string) => {
      const member = keys.members.find((m) => m.id === memberId)
      return member && fromB64(member.key)
    }
    const opened = await openPeek(keys.secret, keys.box, ref!, peek!, identityOf)
    assert.equal(opened.t, 'Can you see this?')
  })

  test('shown notifications go once read, deleted or expired', async ({ client, assert }) => {
    const { phone, grace, id } = await conversation(client)
    await grace.chat.send(id, 'Read me')
    await grace.chat.send(id, 'Not yet read')
    await phone.chat.catchUp()
    const [first, second] = phone.chat.messages(id).slice(-2)
    const [{ thread }] = await phone.chat.previewKeys()
    const shown = [
      { id: 'a', thread, message: first.payload.ref },
      { id: 'b', thread, message: second.payload.ref },
      { id: 'c', thread, message: 'not-fetched-yet' },
      { id: 'd', thread: 'a chat that is gone', message: 'x' },
      { id: 'e' },
    ]
    assert.deepEqual(phone.chat.staleNotifications(shown), ['d'])
    await phone.chat.markRead(id)
    assert.deepEqual(phone.chat.staleNotifications(shown), ['a', 'b', 'd'])
  })

  test("the database alone can't tell whose phone a chat notifies (M-B)", async ({
    client,
    assert,
  }) => {
    const { phone, grace, id } = await conversation(client)
    await phone.chat.setNotifications(id, PHONE)
    const [row] = await links()
    assert.deepEqual(Object.keys(row).sort(), [
      'mailbox_id',
      'ring_key',
      'token_key',
      'token_sealed',
    ])
    assert.notInclude(JSON.stringify(row), PHONE)
    const registrations = await db.from('push_registrations')
    for (const value of Object.values(row)) {
      assert.notInclude(JSON.stringify(registrations), String(value))
    }

    // Each mailbox gets its copy in its own request, so one request doesn't
    // show which mailboxes share a chat.
    const before = grace.requests.length
    await grace.chat.send(id, 'To both of your browsers')
    const sends = grace.requests.slice(before).filter((r) => r.operation === 'mailbox/send')
    assert.isAtLeast(sends.length, 2)
    assert.isTrue(sends.every((r) => r.body.messages.length === 1))
  })

  test("needs the mailbox's read token and a registered phone", async ({ client, assert }) => {
    const { phone, grace, id } = await conversation(client)
    await assert.rejects(() => phone.chat.setNotifications(id, 'cd'.repeat(32)), /unregistered/)
    await assert.rejects(() => phone.chat.refreshNotifications('cd'.repeat(32)), /unregistered/)
    assert.lengthOf(await links(), 0)

    const [{ id: box }] = await phone.chat.boxes()
    const [{ read }] = await grace.chat.boxes()
    await grace.anonymous('mailbox/notify', {
      boxes: [{ id: box, read, ringKey: read }],
      token: PHONE,
    })
    assert.lengthOf(await links(), 0)
  })

  test('the link goes with the registration, the mailbox, or a new owner of the phone', async ({
    client,
    assert,
  }) => {
    const { user, phone, grace, id } = await conversation(client)
    await phone.chat.setNotifications(id, PHONE)
    assert.lengthOf(await links(), 1)
    // Nothing in the database ties the link to the registration (M-B), so
    // it goes the next time it would have notified.
    const push = PushService.fake()
    await PushRegistration.query().delete()
    await grace.chat.send(id, 'Still there?')
    await pause()
    assert.lengthOf(push.notified, 0)
    assert.lengthOf(await links(), 0)
    push.restore()

    // Opening the app again registers the phone, and repeats the choice.
    const register = async (as: User) => {
      const response = await client
        .post('/push/registration')
        .loginAs(as)
        .json({ token: PHONE })
        .withCsrfToken()
      response.assertStatus(204)
    }
    await register(user)
    await phone.reload()
    await phone.chat.refreshNotifications(PHONE)
    assert.lengthOf(await links(), 1)
    await register(user)
    assert.lengthOf(await links(), 1)

    await register(await User.findByOrFail('email', 'grace@example.com'))
    assert.lengthOf(await links(), 0)

    await phone.reload()
    await phone.chat.refreshNotifications(PHONE)
    await phone.chat.leaveBrowser()
    assert.lengthOf(await links(), 0)
  })
})
