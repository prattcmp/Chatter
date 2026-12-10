import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import User from '#models/user'
import AddressProofService from '#services/address_proof_service'
import PushService from '#services/push_service'
import { claimedHashes, makeClaim, proofKeyOf } from '#shared/chat/address_proof'
import { TestBrowser } from '#tests/chat_helpers'
import { overrideConfig } from '#tests/helpers'

const person = (name: string, extra: Partial<User> = {}) =>
  User.create({
    email: `${name.toLowerCase()}@example.com`,
    fullName: `${name} Full`,
    emailVerifiedAt: DateTime.now(),
    ...extra,
  })

/** A browser that has caught up once, as the app does on opening. */
async function browserOf(client: ApiClient, name: string, extra: Partial<User> = {}) {
  const browser = await TestBrowser.open(client, await person(name, extra))
  await browser.chat.catchUp()
  return browser
}

const to = (name: string) => {
  const address = `${name.toLowerCase()}@example.com`
  return { address, label: address }
}

async function setRequests(browser: TestBrowser, value: 'open' | 'ask' | 'block') {
  await User.query().where('id', browser.device.user.id).update({ messageRequests: value })
}

test.group('Message requests', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('open shows the message at once, as before', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const id = await ada.chat.start([to('Grace')], null, 'Hello')
    await grace.chat.catchUp()
    assert.isUndefined(grace.chat.record(id).request)
    assert.deepEqual(grace.transcript(id), ['Ada Full: Hello'])
  })

  test('ask shows only the sender until accepted', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    await setRequests(grace, 'ask')
    const id = await ada.chat.start([to('Grace')], null, 'Hello')

    await grace.chat.catchUp()
    assert.equal(grace.chat.record(id).request, 'pending')
    assert.equal(grace.chat.people(id)[0].name, 'Ada Full')
    // Not a contact to suggest until accepted.
    assert.lengthOf(grace.chat.contacts(), 0)

    await grace.chat.acceptRequest(id)
    assert.isUndefined(grace.chat.record(id).request)
    assert.deepEqual(grace.transcript(id), ['Ada Full: Hello'])
    await grace.chat.send(id, 'Hi Ada')
    await ada.chat.catchUp()
    assert.include(ada.transcript(id), 'Grace Full: Hi Ada')
  })

  test('a declined request is erased and never comes back', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    await setRequests(grace, 'ask')
    const id = await ada.chat.start([to('Grace')], null, 'Buy now')
    await grace.chat.catchUp()
    await grace.chat.declineRequest(id)
    assert.lengthOf(grace.chat.list(), 0)
    assert.isTrue(grace.chat.messages(id).every((m) => m.payload.body === ''))

    await ada.chat.send(id, 'Still there?')
    await grace.chat.catchUp()
    assert.lengthOf(grace.chat.list(), 0)
    // Ada can't tell: Grace never joined either way.
    await ada.chat.catchUp()
    assert.isFalse(ada.chat.people(id)[0].joined)
  })

  test('block turns requests away without notifying', async ({ client, assert, cleanup }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    await setRequests(grace, 'block')
    const original = PushService.notifyInvitation
    let notified = 0
    PushService.notifyInvitation = () => void notified++
    cleanup(() => {
      PushService.notifyInvitation = original
    })

    await ada.chat.start([to('Grace')], null, 'Hello')
    await grace.chat.catchUp()
    assert.lengthOf(grace.chat.list(), 0)
    assert.equal(notified, 0)
    // Picked up and emptied, like any other.
    const left = await db.from('chat_invitations').whereNot('body', '')
    assert.lengthOf(left, 0)
  })

  test('allowlisted senders skip the request', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada', { phone: '+12025550123' })
    const grace = await browserOf(client, 'Grace')
    await setRequests(grace, 'block')
    await grace.chat.setAllowlist(['(202) 555-0123'])
    assert.deepEqual(grace.chat.allowlist(), ['+12025550123'])

    const id = await ada.chat.start([to('Grace')], null, 'Hello')
    await grace.chat.catchUp()
    assert.isUndefined(grace.chat.record(id).request)
    assert.deepEqual(grace.transcript(id), ['Ada Full: Hello'])

    // Under a chat name nothing is shown, so the setting applies.
    await ada.chat.start([to('Grace')], 'Secret admirer', 'Guess who')
    await grace.chat.catchUp()
    assert.lengthOf(grace.chat.list(), 1)
  })

  test('allowlisting an address someone has not verified does nothing', async ({
    client,
    assert,
  }) => {
    const ada = await browserOf(client, 'Ada', { emailVerifiedAt: null })
    const grace = await browserOf(client, 'Grace')
    await setRequests(grace, 'ask')
    await grace.chat.setAllowlist(['ADA@example.com'])
    const id = await ada.chat.start([to('Grace')], null, 'Hello')
    await grace.chat.catchUp()
    assert.equal(grace.chat.record(id).request, 'pending')
  })

  test('the allowlist rejects things that are not addresses', async ({ client, assert }) => {
    const grace = await browserOf(client, 'Grace')
    await assert.rejects(() => grace.chat.setAllowlist(['not an address']))
  })

  test('a claim only counts for the chat and place it was made for', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const account = ada.device.local.identity.secrets
    const proof = AddressProofService.issue(ada.device.user, proofKeyOf(account).key)
    const sender = ada.device.local.identity.public
    const claim = makeClaim(account, proof, 'chat-a', 'member-a', sender)
    const serverKey = AddressProofService.publicKey()

    assert.lengthOf(claimedHashes(serverKey, claim, 'chat-a', 'member-a', sender), 1)
    assert.lengthOf(claimedHashes(serverKey, claim, 'chat-b', 'member-a', sender), 0)
    assert.lengthOf(claimedHashes(serverKey, claim, 'chat-a', 'member-b', sender), 0)
    const forged = { ...claim, proof: { ...claim.proof, hashes: ['someone-else'] } }
    assert.lengthOf(claimedHashes(serverKey, forged, 'chat-a', 'member-a', sender), 0)
  })

  test('the proof endpoint stores nothing', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const tables = async () => {
      const rows = await db.rawQuery("select name from sqlite_master where type = 'table'")
      const counts: Record<string, number> = {}
      for (const { name } of rows) {
        const [{ total }] = await db.from(name).count('* as total')
        counts[name] = Number(total)
      }
      return counts
    }
    const before = await tables()
    const key = proofKeyOf(ada.device.local.identity.secrets).key
    const response = await ada.device.call(client, 'post', '/door/proof', { key })
    response.assertStatus(200)
    assert.lengthOf(response.body().proof.hashes, 1)
    assert.deepEqual(await tables(), before)
  })

  test('the setting is saved from Settings → Messages', async ({ client, assert }) => {
    const user = await person('Ada')
    const response = await client
      .post('/settings/messages/requests')
      .loginAs(user)
      .withCsrfToken()
      .form({ messageRequests: 'ask' })
      .redirects(0)
    response.assertStatus(302)
    await user.refresh()
    assert.equal(user.messageRequests, 'ask')
  })
})
