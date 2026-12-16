import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import mail from '@adonisjs/mail/services/main'
import User from '#models/user'
import { type Photo, boardKeys, chatKeys } from '#shared/chat/protocol'
import { fromB64, randomBytes, toB64 } from '#shared/e2ee/bytes'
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

const photo = (): Photo => ({ mime: 'image/jpeg', data: toB64(randomBytes(300)) })

/** Ada's group with Grace and Linus, who have both written. */
async function group(client: ApiClient) {
  const ada = await browserOf(client, 'Ada')
  const grace = await browserOf(client, 'Grace')
  const linus = await browserOf(client, 'Linus')
  const id = await ada.chat.start([to('Grace'), to('Linus')], null, 'Hi both')
  await grace.chat.catchUp()
  await grace.chat.send(id, 'Grace here')
  await linus.chat.catchUp()
  await linus.chat.send(id, 'Linus here')
  for (const browser of [ada, grace, linus, ada, grace]) await browser.chat.catchUp()
  const idOf = (browser: TestBrowser) => browser.chat.record(id).selfId
  return { ada, grace, linus, id, idOf }
}

test.group('Group chats', (g) => {
  g.each.setup(resetDatabase)
  g.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  g.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('whoever starts a group owns it, and only the owner makes admins', async ({
    client,
    assert,
  }) => {
    const { ada, grace, linus, id, idOf } = await group(client)
    assert.equal(ada.chat.group(id)!.role, 'owner')
    assert.equal(grace.chat.group(id)!.role, 'member')
    assert.equal(grace.chat.group(id)!.owner, idOf(ada))

    await assert.rejects(() => grace.chat.setAdmin(id, idOf(linus), true))
    await ada.chat.setAdmin(id, idOf(grace), true)
    await grace.chat.catchUp()
    await linus.chat.catchUp()
    assert.equal(grace.chat.group(id)!.role, 'admin')
    const seen = linus.chat.people(id).find((p) => p.memberId === idOf(grace))
    assert.equal(seen?.role, 'admin')
    assert.isFalse(grace.chat.group(id)!.can(idOf(linus)).admin)

    // A chat of two has none of this.
    const pair = await ada.chat.start([to('Grace')], null, 'Just us')
    assert.isNull(ada.chat.group(pair))
  }).timeout(90_000)

  test('admins remove members but not the owner or admins; the removed get nothing more', async ({
    client,
    assert,
  }) => {
    const { ada, grace, linus, id, idOf } = await group(client)
    await ada.chat.setAdmin(id, idOf(grace), true)
    await grace.chat.catchUp()

    await assert.rejects(() => grace.chat.removeMember(id, idOf(ada)))
    await assert.rejects(() => linus.chat.removeMember(id, idOf(grace)))
    await grace.chat.removeMember(id, idOf(linus))

    await ada.chat.send(id, 'Without Linus')
    await linus.chat.catchUp()
    assert.equal(linus.chat.group(id)!.over, 'removed')
    assert.notInclude(linus.transcript(id), 'Ada Full: Without Linus')
    assert.isTrue(linus.requests.some((r) => r.operation === 'mailbox/remove'))
    await assert.rejects(() => linus.chat.send(id, 'Still here?'))

    await grace.chat.catchUp()
    assert.include(grace.transcript(id), 'Ada Full: Without Linus')
    const gone = grace.chat.people(id).find((p) => p.memberId === idOf(linus))
    assert.equal(gone?.gone, 'removed')

    // Only the owner removes an admin.
    await ada.chat.setAdmin(id, idOf(grace), false)
    await ada.chat.setAdmin(id, idOf(grace), true)
    await ada.chat.removeMember(id, idOf(grace))
    await grace.chat.catchUp()
    assert.equal(grace.chat.group(id)!.over, 'removed')
  }).timeout(90_000)

  test("anyone but the owner leaves, keeping what's there until they delete it", async ({
    client,
    assert,
  }) => {
    const { ada, grace, linus, id, idOf } = await group(client)
    await assert.rejects(() => ada.chat.leaveGroup(id))
    assert.isFalse(ada.chat.group(id)!.canLeave)

    await linus.chat.leaveGroup(id)
    assert.equal(linus.chat.group(id)!.over, 'left')
    assert.include(linus.transcript(id), 'Ada Full: Hi both')
    await ada.chat.send(id, 'Bye Linus')
    await linus.chat.catchUp()
    assert.notInclude(linus.transcript(id), 'Ada Full: Bye Linus')

    await grace.chat.catchUp()
    const left = grace.chat.people(id).find((p) => p.memberId === idOf(linus))
    assert.equal(left?.gone, 'left')

    await linus.chat.forget(id)
    assert.notInclude(
      linus.chat.list().map((c) => c.record.chatId),
      id
    )
  }).timeout(90_000)

  test('the owner and admins delete anyone’s message for everyone; others can’t', async ({
    client,
    assert,
  }) => {
    const { ada, grace, linus, id, idOf } = await group(client)
    await ada.chat.setAdmin(id, idOf(grace), true)
    await grace.chat.catchUp()
    await linus.chat.send(id, 'Oops')
    await grace.chat.catchUp()
    const oops = grace.chat
      .messages(id)
      .find((m) => m.memberId === idOf(linus) && m.payload.body === 'Oops')!

    await grace.chat.deleteMessage(id, idOf(linus), oops.payload.ref, true)
    await ada.chat.catchUp()
    await linus.chat.catchUp()
    assert.notInclude(ada.transcript(id), 'Linus Full: Oops')
    assert.notInclude(linus.transcript(id), 'me: Oops')

    // Linus isn't allowed, so his app won't, and nobody else's takes it.
    const grace1 = ada.chat.messages(id).find((m) => m.memberId === idOf(grace))!
    await assert.rejects(() => linus.chat.deleteMessage(id, idOf(grace), grace1.payload.ref, true))
    const forged = {
      ...(linus.chat as any).payload(id, 'delete', grace1.payload.ref),
      of: idOf(grace),
    }
    await (linus.chat as any).sendPayload(id, forged)
    await ada.chat.catchUp()
    assert.include(ada.transcript(id), 'Grace Full: Grace here')
  }).timeout(90_000)

  test('anyone names the group; only the owner and admins change its photo', async ({
    client,
    assert,
  }) => {
    const { ada, grace, linus, id, idOf } = await group(client)
    await linus.chat.renameGroup(id, 'Book club')
    await ada.chat.catchUp()
    await grace.chat.catchUp()
    assert.equal(ada.chat.group(id)!.name, 'Book club')
    assert.equal(grace.chat.group(id)!.name, 'Book club')

    await assert.rejects(() => linus.chat.setGroupPhoto(id, photo()))
    const forged = { ...(linus.chat as any).payload(id, 'group', ''), set: 'photo', photo: photo() }
    await (linus.chat as any).sendPayload(id, forged)
    await ada.chat.catchUp()
    assert.isNull(ada.chat.group(id)!.photo)

    await ada.chat.setAdmin(id, idOf(grace), true)
    await grace.chat.catchUp()
    const chosen = photo()
    await grace.chat.setGroupPhoto(id, chosen)
    await ada.chat.catchUp()
    await linus.chat.catchUp()
    assert.deepEqual(ada.chat.group(id)!.photo, chosen)
    assert.deepEqual(linus.chat.group(id)!.photo, chosen)
  }).timeout(90_000)

  test('the owner hands over the group, and the new owner deletes it for everyone', async ({
    client,
    assert,
  }) => {
    const { ada, grace, linus, id, idOf } = await group(client)
    await ada.chat.makeOwner(id, idOf(grace))
    await grace.chat.catchUp()
    assert.equal(grace.chat.group(id)!.role, 'owner')
    assert.equal(ada.chat.group(id)!.role, 'admin')
    await assert.rejects(() => ada.chat.deleteGroup(id))
    // Now Ada can leave.
    assert.isTrue(ada.chat.group(id)!.canLeave)

    await grace.chat.deleteGroup(id)
    await ada.chat.catchUp()
    await linus.chat.catchUp()
    for (const browser of [ada, grace, linus]) {
      assert.notInclude(
        browser.chat.list().map((c) => c.record.chatId),
        id
      )
      assert.deepEqual(browser.transcript(id), [])
    }
  }).timeout(90_000)

  test('a profile picture goes out with the next message, only under the account name', async ({
    client,
    assert,
  }) => {
    const { ada, grace, id, idOf } = await group(client)
    const picture = photo()
    await ada.chat.setAvatar(picture)
    await ada.chat.send(id, 'New picture')
    await grace.chat.catchUp()
    const seen = grace.chat.people(id).find((p) => p.memberId === idOf(ada))
    assert.deepEqual(seen?.avatar, picture)

    const other = await ada.chat.start([to('Grace')], 'Zed', 'Guess who')
    await grace.chat.catchUp()
    assert.isNull(grace.chat.people(other)[0].avatar)

    await ada.chat.setAvatar(null)
    await ada.chat.send(id, 'No picture')
    await grace.chat.catchUp()
    assert.isNull(grace.chat.people(id).find((p) => p.memberId === idOf(ada))?.avatar ?? null)
  }).timeout(90_000)

  test('group notifications start off, and each phone asks once', async ({ client, assert }) => {
    const { ada, grace, id } = await group(client)
    assert.equal(await grace.chat.notifications(id), 'off')
    assert.isTrue(await grace.chat.asksAboutNotifications(id))
    await grace.chat.askedAboutNotifications(id)
    assert.isFalse(await grace.chat.asksAboutNotifications(id))

    const pair = await ada.chat.start([to('Grace')], null, 'Just us')
    assert.equal(await ada.chat.notifications(pair), 'on')
    assert.isFalse(await ada.chat.asksAboutNotifications(pair))
  }).timeout(90_000)
})

/** A browser's own mailbox in a chat: its id and current send token. */
const boxOf = async (browser: TestBrowser, chatId: string) =>
  (await browser.store.get<{ box: { id: string; send: string } }>(`local/${chatId}`))!.box

test.group('Group chats: new keys when someone goes', (g) => {
  g.each.setup(resetDatabase)
  g.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  g.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('removing someone moves the group to a board, and send tokens, they never get', async ({
    client,
    assert,
  }) => {
    const { ada, grace, linus, id, idOf } = await group(client)
    const graceBefore = await boxOf(grace, id)
    const linusSecret = linus.chat.record(id).secret

    await ada.chat.removeMember(id, idOf(linus))
    assert.lengthOf(ada.chat.record(id).boards ?? [], 1)
    // Written before Grace has the new board: it still reaches her.
    await ada.chat.send(id, 'Moved on')

    await grace.chat.catchUp()
    assert.deepEqual(grace.chat.record(id).boards, ada.chat.record(id).boards)
    assert.include(grace.transcript(id), 'Ada Full: Moved on')
    await grace.chat.send(id, 'Just us now')
    await ada.chat.catchUp()
    assert.include(ada.transcript(id), 'Grace Full: Just us now')

    // Linus gets neither the new board nor anything on it.
    await linus.chat.catchUp()
    assert.isUndefined(linus.chat.record(id).boards)
    assert.notInclude(linus.transcript(id), 'Grace Full: Just us now')
    const old = chatKeys(fromB64(linusSecret))
    const next = boardKeys(fromB64(ada.chat.record(id).boards![0]))
    await assert.rejects(() =>
      linus.anonymous('board/read', { id: next.boardId, token: old.boardToken, after: 0 })
    )

    // Grace's mailbox has a new send token, and the one Linus saw stopped
    // working once Ada and Grace had both moved.
    await grace.chat.catchUp()
    const graceAfter = await boxOf(grace, id)
    assert.equal(graceAfter.id, graceBefore.id)
    assert.notEqual(graceAfter.send, graceBefore.send)
    await assert.rejects(() => linus.anonymous('mailbox/bundle', graceBefore))
    await ada.anonymous('mailbox/bundle', graceAfter)
  }).timeout(90_000)

  test('when someone leaves, the owner moves the group', async ({ client, assert }) => {
    const { ada, grace, linus, id } = await group(client)
    await linus.chat.leaveGroup(id)
    await ada.chat.catchUp()
    assert.lengthOf(ada.chat.record(id).boards ?? [], 1)
    await grace.chat.catchUp()
    assert.deepEqual(grace.chat.record(id).boards, ada.chat.record(id).boards)

    await grace.chat.send(id, 'Bye Linus')
    await ada.chat.catchUp()
    assert.include(ada.transcript(id), 'Grace Full: Bye Linus')
    await linus.chat.catchUp()
    assert.isUndefined(linus.chat.record(id).boards)
  }).timeout(90_000)

  test("another of a member's browsers follows the group to its new board", async ({
    client,
    assert,
  }) => {
    const { ada, grace, linus, id, idOf } = await group(client)
    const tablet = await TestBrowser.open(client, grace.device.user, grace)
    await tablet.chat.catchUp()
    await ada.chat.removeMember(id, idOf(linus))

    await tablet.chat.catchUp()
    assert.lengthOf(tablet.chat.record(id).boards ?? [], 1)
    await ada.chat.send(id, 'Hello both of you')
    await tablet.chat.catchUp()
    await grace.chat.catchUp()
    assert.include(tablet.transcript(id), 'Ada Full: Hello both of you')
    assert.include(grace.transcript(id), 'Ada Full: Hello both of you')

    await tablet.chat.send(id, 'From the tablet')
    await ada.chat.catchUp()
    assert.include(ada.transcript(id), 'Grace Full: From the tablet')
  }).timeout(120_000)

  test('someone removed before joining is invited no more', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    await person('Linus')
    const id = await ada.chat.start([to('Grace'), to('Linus')], null, 'Hi both')
    await grace.chat.catchUp()
    await grace.chat.send(id, 'Grace here')
    await ada.chat.catchUp()

    const linusId = ada.chat.record(id).invited.find((i) => i.address === 'linus@example.com')!
    await ada.chat.removeMember(id, linusId.memberId)
    const before = ada.requests.length
    await ada.chat.send(id, 'Only Grace')
    assert.isFalse(ada.requests.slice(before).some((r) => r.operation === 'door/invite'))
    await grace.chat.catchUp()
    assert.include(grace.transcript(id), 'Ada Full: Only Grace')
  }).timeout(90_000)
})
