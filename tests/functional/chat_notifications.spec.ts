import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import PushRegistration from '#models/push_registration'
import User from '#models/user'
import PushService, { INVITATION, NEW_MESSAGE } from '#services/push_service'
import { newRef, ringFor } from '#shared/chat/protocol'
import { DEFAULT_FOLLOW_UPS } from '#shared/chat/follow_ups'
import { TestBrowser } from '#tests/chat_helpers'
import { settle } from '#tests/e2ee_helpers'
import { withSignIn, fakeMail } from '#tests/helpers'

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
  withSignIn(group)
  group.each.setup(fakeMail)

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

  test('a notification says nothing about the message, and leads to its chat on that phone only (M-B)', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { phone, laptop, grace, id } = await conversation(client)
    const push = PushService.fake()
    cleanup(push.restore)
    await phone.chat.setNotifications(id, PHONE)

    // The database alone can't tell whose phone a chat notifies.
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

    await grace.chat.send(id, 'Lunch at "noon"?')
    assert.isTrue(await settle(() => push.sent.length === 1))
    const { payload } = push.sent[0]
    // Nothing about the message, not even sealed: "New message", and which chat
    // only for the phone that can work it out.
    assert.deepEqual(Object.keys(payload).sort(), ['aps', 'ref', 'ring'])
    assert.deepEqual(payload.aps, { ...NEW_MESSAGE.aps, 'mutable-content': 1 })
    assert.notInclude(JSON.stringify(payload), 'noon')
    const { ref, ring } = payload
    assert.equal(await phone.chat.chatForRing(ref!, ring!), id)
    assert.isNull(await laptop.chat.chatForRing(ref!, ring!))
    assert.isNull(await phone.chat.chatForRing(ref!, 'x'.repeat(43)))

    // What the notification extension gets, and what it does with it
    // (NotificationChats.swift): the chat whose ring key turns ref into ring.
    const [chat] = await phone.chat.notificationChats()
    assert.deepEqual(Object.keys(chat).sort(), ['rings', 'thread'])
    assert.isTrue(chat.rings.some((key) => ringFor(key, ref!) === ring))
    const [laptopChat] = await laptop.chat.notificationChats()
    assert.equal(laptopChat.thread, chat.thread, 'the same tag on every browser')
    assert.isFalse(laptopChat.rings.some((key) => ringFor(key, ref!) === ring))

    // A second message gets values that have nothing in common with the first. Each
    // mailbox gets its copy in its own request, so one request doesn't show which
    // mailboxes share a chat.
    const before = grace.requests.length
    await grace.chat.send(id, 'To both of your browsers')
    assert.isTrue(await settle(() => push.sent.length === 2))
    assert.notEqual(push.sent[1].payload.ref, ref)
    assert.notEqual(push.sent[1].payload.ring, ring)
    const sends = grace.requests.slice(before).filter((r) => r.operation === 'mailbox/send')
    assert.isAtLeast(sends.length, 2)
    assert.isTrue(sends.every((r) => r.body.messages.length === 1))

    // An older app still sends a sealed preview: it's dropped, never passed on.
    const { box } = (await phone.store.get<{ box: { id: string; send: string } }>(`local/${id}`))!
    const oldRef = newRef()
    await grace.anonymous('mailbox/send', {
      messages: [
        {
          id: box.id,
          send: box.send,
          ref: oldRef,
          body: 'An older app',
          ring: ringFor(chat.rings[0], oldRef),
          peek: 'A'.repeat(598),
        },
      ],
    })
    assert.isTrue(await settle(() => push.sent.length === 3))
    assert.deepEqual(Object.keys(push.sent[2].payload).sort(), ['aps', 'ref', 'ring'])
  }).timeout(60_000)

  test('every message carries a unique ring; notifications and reminders go once read', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { phone, laptop, grace, id } = await conversation(client)
    const push = PushService.fake()
    cleanup(push.restore)
    await phone.chat.setNotifications(id, PHONE)
    await grace.chat.send(id, 'Read me')
    await grace.chat.send(id, 'Me too')
    assert.isTrue(await settle(() => push.sent.length === 2))
    const sent = [phone, laptop, grace].flatMap((b) =>
      b.requests.filter((r) => r.operation === 'mailbox/send').flatMap((r) => r.body.messages)
    )
    assert.isAbove(sent.length, 3)
    for (const message of sent) assert.match(message.ring, /^[\w-]{43}$/)
    assert.equal(new Set(sent.map((m) => m.ring)).size, sent.length)
    for (const message of sent) assert.notProperty(message, 'peek')

    // By the mailbox ref each came with (the 10-minute reminder for each, or
    // the chat's series, keep the ref of the message they're about).
    const [{ thread }] = await phone.chat.notificationChats()
    const [first, second] = push.sent.map((s) => s.payload.ref!)
    const shown = [
      { id: 'a', thread, ref: first },
      { id: 'b', thread, ref: second },
      { id: 'c', thread, ref: newRef() },
      { id: 'd', thread: 'a chat that is gone', ref: first },
      { id: 'e' },
    ]
    // Not fetched yet: nobody can have read them here.
    assert.deepEqual(await phone.chat.staleNotifications(shown), ['d'])
    await phone.chat.catchUp()
    assert.deepEqual(await phone.chat.staleNotifications(shown), ['d'])
    await phone.chat.markRead(id)
    assert.deepEqual(await phone.chat.staleNotifications(shown), ['a', 'b', 'd'])

    // A new one isn't read until it's read.
    await grace.chat.send(id, 'And another')
    assert.isTrue(await settle(() => push.sent.length === 3))
    await phone.chat.catchUp()
    const later = { id: 'f', thread, ref: push.sent[2].payload.ref! }
    assert.deepEqual(await phone.chat.staleNotifications([later]), [])
    // Deleted for everyone before it was read: nothing left to remind about.
    const message = phone.chat.messages(id).at(-1)!
    assert.equal(message.payload.body, 'And another')
    await grace.chat.deleteMessage(id, grace.chat.record(id).selfId, message.payload.ref)
    await phone.chat.catchUp()
    assert.deepEqual(await phone.chat.staleNotifications([later]), ['f'])

    // A chat that no longer notifies this phone takes its reminders with it.
    await grace.chat.send(id, 'Quiet now')
    assert.isTrue(await settle(() => push.sent.length === 4))
    const quiet = { id: 'g', thread, ref: push.sent[3].payload.ref! }
    assert.deepEqual(await phone.chat.staleNotifications([quiet]), [])
    await phone.chat.setNotifications(id, null)
    assert.deepEqual(await phone.chat.staleNotifications([quiet]), ['g'])
  }).timeout(60_000)

  test('a first message from someone new says only that, and can be counted on the icon', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { user } = await conversation(client)
    const push = PushService.fake()
    cleanup(push.restore)
    const alan = await TestBrowser.open(
      client,
      await User.create({
        email: 'alan@example.com',
        fullName: 'Alan',
        emailVerifiedAt: DateTime.now(),
      })
    )
    await alan.chat.start([to(user.email!)], null, 'Hello from Alan')
    assert.isTrue(await settle(() => push.sent.length === 1))
    // The same words as any message, no chat, and the extension wakes to count it (IconBadge.swift).
    assert.deepEqual(push.sent, [{ token: PHONE, payload: INVITATION }])
    assert.deepEqual(INVITATION, { aps: { ...NEW_MESSAGE.aps, 'mutable-content': 1 } })
  })

  test('which reminders come is chosen on the phone and tells the server nothing', async ({
    client,
    assert,
  }) => {
    const { phone, laptop, id } = await conversation(client)

    assert.deepEqual(await phone.chat.followUpSettings(), DEFAULT_FOLLOW_UPS)
    const chosen = { ...DEFAULT_FOLLOW_UPS, '10m': false, '7d': true }
    await phone.chat.setFollowUpSettings(chosen)
    await phone.reload()
    assert.deepEqual(await phone.chat.followUpSettings(), chosen)
    // Each phone chooses for itself.
    assert.deepEqual(await laptop.chat.followUpSettings(), DEFAULT_FOLLOW_UPS)

    // Only chats that notify this phone are handed to the notification extension.
    assert.lengthOf(await phone.chat.notificationChats(), 1)
    await phone.chat.setNotifications(id, null)
    assert.deepEqual(await phone.chat.notificationChats(), [])

    // Kept on this phone only: nothing went to the server for any of it.
    // (Encrypted bodies are base64, so only a whole value or key would be ours.)
    const settingsSent = phone.requests.filter((r) =>
      /follow-ups|"(10m|7d)"/.test(JSON.stringify(r.body ?? ''))
    )
    assert.lengthOf(settingsSent, 0)
  }).timeout(60_000)

  test('a link needs a read token and registered phone, and goes with either', async ({
    client,
    assert,
  }) => {
    const { user, phone, grace, id } = await conversation(client)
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
  }).timeout(60_000)
})
