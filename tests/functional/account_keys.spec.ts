import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import mail from '@adonisjs/mail/services/main'
import User from '#models/user'
import AddressProofService from '#services/address_proof_service'
import { type JoinKey, joinEntry, vouchEntry } from '#shared/chat/protocol'
import { generateIdentity } from '#shared/e2ee/keys'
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

/** A chat from `from` to `with`, answered, so both have seen each other's account. */
async function talk(from: TestBrowser, other: TestBrowser, name: string | null = null) {
  const id = await from.chat.start([to(other.device.user.fullName!.split(' ')[0])], name, 'Hello')
  await other.chat.catchUp()
  await other.chat.send(id, 'Hi')
  await from.chat.catchUp()
  await other.chat.catchUp()
  return id
}

/** A server that gives `instead`'s keys for `victim`, and passes what's sealed to them on. */
function swapLookups(browser: TestBrowser, victim: string, instead: string) {
  const real = browser.anonymous
  browser.anonymous = (operation, body: any) =>
    real(
      operation,
      operation.startsWith('door/') && body.address === victim
        ? { ...body, address: instead }
        : body
    )
  return browser.reload()
}

test.group('Account keys (M-A, L-J)', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('one safety number covers every chat with someone, and verifying carries over', async ({
    client,
    assert,
  }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')

    const first = await talk(ada, grace)
    const [adas] = await ada.chat.safetyNumbers(first)
    const [graces] = await grace.chat.safetyNumbers(first)
    assert.equal(adas.scope, 'account')
    assert.equal(adas.number, graces.number)
    assert.isFalse(adas.verified)
    assert.isNull(adas.warning)
    assert.isTrue(ada.chat.people(first)[0].vouched)
    await ada.chat.markVerified(first, adas.memberId)

    const second = await talk(ada, grace)
    const [again] = await ada.chat.safetyNumbers(second)
    assert.equal(again.number, adas.number)
    assert.isTrue(again.verified)
    assert.isNull(ada.chat.people(second)[0].keyWarning)

    // Under a chat name nothing ties the chat to an account.
    const named = await talk(ada, grace, 'Ace')
    const [only] = await ada.chat.safetyNumbers(named)
    assert.equal(only.scope, 'chat')
    assert.notEqual(only.number, adas.number)
    assert.isFalse(grace.chat.people(named)[0].vouched)
    await assert.rejects(() => ada.chat.markVerified(named, only.memberId))
  })

  test('a new chat to someone known is held when the server swaps their keys', async ({
    client,
    assert,
  }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const mallory = await browserOf(client, 'Mallory')
    await talk(ada, grace)

    await swapLookups(ada, 'grace@example.com', 'mallory@example.com')
    const id = await ada.chat.start([to('Grace')], null, 'Just between us')
    const [held] = ada.chat.people(id)
    assert.equal(held.keyWarning?.kind, 'changed')
    await mallory.chat.catchUp()
    assert.lengthOf(mallory.chat.list(), 0)
    // Trying again later still doesn't send it.
    ada.offset += 60 * 60 * 1000
    await ada.chat.catchUp()
    await mallory.chat.catchUp()
    assert.lengthOf(mallory.chat.list(), 0)

    // Ada can still go ahead, once she's said so.
    await ada.chat.acceptKeyChange(id, held.memberId)
    assert.isNull(ada.chat.people(id)[0].keyWarning)
    await mallory.chat.catchUp()
    assert.deepEqual(mallory.transcript(id), ['Ada Full: Just between us'])
  })

  test("an invitation claiming a known person's address from another account is only a request", async ({
    client,
    assert,
    cleanup,
  }) => {
    const adaUser = await person('Ada')
    const ada = await TestBrowser.open(client, adaUser)
    const grace = await browserOf(client, 'Grace')
    const mallory = await browserOf(client, 'Mallory')
    // Fetches Ada's address proof, which her invitations then carry.
    await ada.chat.catchUp()
    await talk(ada, grace)

    // A server that vouches Ada's address for Mallory's account.
    const real = AddressProofService.issue
    AddressProofService.issue = (_user, key) => real.call(AddressProofService, adaUser, key)
    cleanup(() => {
      AddressProofService.issue = real
    })
    await mallory.chat.catchUp()
    AddressProofService.issue = real
    const id = await mallory.chat.start([to('Grace')], null, "It's Ada, new phone")

    await grace.chat.catchUp()
    assert.equal(grace.chat.record(id).request, 'pending')
    assert.equal(grace.chat.people(id)[0].keyWarning?.kind, 'changed')

    // Ada herself still gets through, unwarned.
    const fromAda = await ada.chat.start([to('Grace')], null, 'Me again')
    await grace.chat.catchUp()
    assert.isUndefined(grace.chat.record(fromAda).request)
    assert.isNull(grace.chat.people(fromAda)[0].keyWarning)
  })

  test("a place the creator's account takes for an invitee is flagged (L-J)", async ({
    client,
    assert,
  }) => {
    const ada = await browserOf(client, 'Ada')
    await browserOf(client, 'Grace')
    const hopper = await browserOf(client, 'Hopper')
    const id = await ada.chat.start([to('Grace'), to('Hopper')], null, 'Hello both')

    // Ada knows every join key, so she can join as Grace before Grace does.
    const places = ada.chat['vault'].get<{ memberId: string; joinKey: JoinKey }[]>(`places/${id}`)!
    const grace = ada.chat.people(id).find((p) => p.invited?.address === 'grace@example.com')!
    const { joinKey } = places.find((p) => p.memberId === grace.memberId)!
    const fake = generateIdentity()
    await ada.chat['postToBoard'](id, joinEntry(id, grace.memberId, fake.public, joinKey))
    await ada.chat['postToBoard'](
      id,
      vouchEntry(id, grace.memberId, fake, ada.device.local.identity)
    )

    await hopper.chat.catchUp()
    await hopper.chat.send(id, 'Hi')
    const seen = hopper.chat.people(id).find((p) => p.memberId === grace.memberId)!
    assert.isTrue(seen.joined)
    assert.equal(seen.keyWarning?.kind, 'changed')
    const creator = hopper.chat.people(id).find((p) => p.memberId !== grace.memberId)!
    assert.isNull(creator.keyWarning)
  })
})
