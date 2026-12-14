import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import PushRegistration from '#models/push_registration'
import User from '#models/user'
import PushService, { NEW_MESSAGE } from '#services/push_service'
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
    assert.deepEqual(aps, NEW_MESSAGE.aps)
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
