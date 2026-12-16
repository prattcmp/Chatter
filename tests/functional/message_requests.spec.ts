import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import User from '#models/user'
import AddressProofService from '#services/address_proof_service'
import PushService from '#services/push_service'
import { claimedHashes, makeClaim, proofKeyOf } from '#shared/chat/address_proof'
import { generateIdentity } from '#shared/e2ee/keys'
import { TestBrowser } from '#tests/chat_helpers'
import { TestDevice } from '#tests/e2ee_helpers'
import { overrideConfig, resetDatabase } from '#tests/helpers'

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
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('ask holds requests: accepted ones open, declined ones are erased for good', async ({
    client,
    assert,
  }) => {
    const ada = await browserOf(client, 'Ada')
    const linus = await browserOf(client, 'Linus')
    const alan = await browserOf(client, 'Alan', { emailVerifiedAt: null })
    const grace = await browserOf(client, 'Grace')
    await setRequests(grace, 'ask')

    // A declined request is erased and never comes back.
    const spam = await linus.chat.start([to('Grace')], null, 'Buy now')
    await grace.chat.catchUp()
    await grace.chat.declineRequest(spam)
    assert.lengthOf(grace.chat.list(), 0)
    assert.isTrue(grace.chat.messages(spam).every((m) => m.payload.body === ''))
    await linus.chat.send(spam, 'Still there?')
    await grace.chat.catchUp()
    assert.lengthOf(grace.chat.list(), 0)
    // Linus can't tell: Grace never joined either way.
    await linus.chat.catchUp()
    assert.isFalse(linus.chat.people(spam)[0].joined)

    // Allowlisting an address someone has not verified does nothing.
    await assert.rejects(() => grace.chat.setAllowlist(['not an address']))
    await grace.chat.setAllowlist(['ALAN@example.com'])
    const unverified = await alan.chat.start([to('Grace')], null, 'Hello')
    await grace.chat.catchUp()
    assert.equal(grace.chat.record(unverified).request, 'pending')

    // Only the sender is shown until accepted.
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
  }).timeout(60_000)

  test('block turns requests away without notifying, except from the allowlist', async ({
    client,
    assert,
    cleanup,
  }) => {
    const ada = await browserOf(client, 'Ada', { phone: '+12025550123' })
    const linus = await browserOf(client, 'Linus')
    const grace = await browserOf(client, 'Grace')
    await setRequests(grace, 'block')
    await grace.chat.setAllowlist(['(202) 555-0123'])
    assert.deepEqual(grace.chat.allowlist(), ['+12025550123'])
    const original = PushService.notifyInvitation
    let notified = 0
    PushService.notifyInvitation = () => void notified++
    cleanup(() => {
      PushService.notifyInvitation = original
    })

    await linus.chat.start([to('Grace')], null, 'Hello')
    await grace.chat.catchUp()
    assert.lengthOf(grace.chat.list(), 0)
    assert.equal(notified, 0)
    // Picked up and emptied, like any other.
    const left = await db.from('chat_invitations').whereNot('body', '')
    assert.lengthOf(left, 0)

    // Allowlisted senders skip the request.
    const id = await ada.chat.start([to('Grace')], null, 'Hello')
    await grace.chat.catchUp()
    assert.isUndefined(grace.chat.record(id).request)
    assert.deepEqual(grace.transcript(id), ['Ada Full: Hello'])

    // Under a chat name nothing is shown, so the setting applies.
    await ada.chat.start([to('Grace')], 'Secret admirer', 'Guess who')
    await grace.chat.catchUp()
    assert.lengthOf(grace.chat.list(), 1)
  }).timeout(60_000)

  test('an address claim counts only for its chat and place; the proof endpoint stores nothing', async ({
    client,
    assert,
  }) => {
    const user = await person('Ada')
    const identity = generateIdentity()
    const account = identity.secrets
    const proof = AddressProofService.issue(user, proofKeyOf(account).key)
    const sender = identity.public
    const claim = makeClaim(account, proof, 'chat-a', 'member-a', sender)
    const serverKey = AddressProofService.publicKey()

    assert.lengthOf(claimedHashes(serverKey, claim, 'chat-a', 'member-a', sender), 1)
    assert.lengthOf(claimedHashes(serverKey, claim, 'chat-b', 'member-a', sender), 0)
    assert.lengthOf(claimedHashes(serverKey, claim, 'chat-a', 'member-b', sender), 0)
    const forged = { ...claim, proof: { ...claim.proof, hashes: ['someone-else'] } }
    assert.lengthOf(claimedHashes(serverKey, forged, 'chat-a', 'member-a', sender), 0)

    const ada = await TestDevice.create(client, user)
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
    const key = proofKeyOf(ada.local.identity.secrets).key
    const response = await ada.call(client, 'post', '/door/proof', { key })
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
