import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import env from '#start/env'
import User from '#models/user'
import AccountService from '#services/account_service'
import AddressProofService from '#services/address_proof_service'
import { sqlTime } from '#services/database'
import DefaultUserService from '#services/default_user_service'
import UsernameService, { MAX_HOLDS } from '#services/username_service'
import { addressHash } from '#shared/chat/address_proof'
import { TestBrowser, signedPasses } from '#tests/chat_helpers'
import { TestDevice } from '#tests/e2ee_helpers'
import { fakeMagicLinks, overrideConfig, resetDatabase } from '#tests/helpers'

/**
 * Optional usernames: set in Settings → Messages, unique however they're
 * typed, and a way to start a chat with someone. Never a way to sign in.
 */

const person = (name: string, extra: Partial<User> = {}) =>
  User.create({
    email: `${name.toLowerCase()}@example.com`,
    fullName: `${name} Full`,
    emailVerifiedAt: DateTime.now(),
    ...extra,
  })

async function anon(operation: string, body: unknown) {
  const response = await fetch(`http://${env.get('HOST')}:${env.get('PORT')}/m/${operation}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: (await response.json()) as any }
}

async function usernameOf(user: User) {
  const row = await db.from('users').where('id', user.id).select('username').first()
  return row?.username ?? null
}

/** Whether `user` could save `name`. */
async function claims(user: User, name: string) {
  const outcome = await UsernameService.claim(user, name)
  return outcome.ok
}

/** Lets every hold run out, as if 30 days had passed. */
async function holdsRunOut() {
  const past = sqlTime(DateTime.now().minus({ minutes: 1 }))
  await db.from('username_holds').update({ released_until: past })
}

function saveUsername(client: ApiClient, user: User, username: string) {
  return client
    .post('/settings/messages/username')
    .loginAs(user)
    .withCsrfToken()
    .header('referer', '/settings/messages')
    .form({ username })
    .redirects(0)
}

test.group('Usernames / choosing one', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('saved in lowercase from Settings → Messages, and shown back to its owner', async ({
    client,
    assert,
  }) => {
    const ada = await person('Ada')
    const saved = await saveUsername(client, ada, '@Ada_L')
    saved.assertStatus(302)
    saved.assertHeader('location', '/settings/messages')
    saved.assertFlashMessage('success', 'Your username is @ada_l.')
    assert.equal(await usernameOf(ada), 'ada_l')

    const page = await client.get('/settings/messages').loginAs(ada).accept('json')
    page.assertStatus(200)
    assert.equal(page.body().username, 'ada_l')
    const state = await client.get('/app-state').loginAs(ada).accept('json')
    assert.equal(state.body().user.username, 'ada_l')
  })

  test('refuses names that break the rules, saying why', async ({ client, assert }) => {
    const ada = await person('Ada')
    const cases = [
      ['ab', 'Use at least 3 characters.'],
      ['9lives', 'Start with a letter.'],
      ['ada.l', 'Use only letters, numbers and underscores.'],
      ['admin', "That username can't be used."],
    ]
    for (const [typed, message] of cases) {
      const response = await saveUsername(client, ada, typed)
      response.assertStatus(302)
      response.assertFlashMessage('inputErrorsBag', { username: [message] })
    }
    assert.isNull(await usernameOf(ada))
  })

  test('unique however it is typed, down to the database', async ({ client, assert }) => {
    const ada = await person('Ada', { username: 'ada' })
    const bob = await person('Bob')
    const taken = await saveUsername(client, bob, 'ADA')
    taken.assertFlashMessage('inputErrorsBag', { username: ['That username is taken.'] })
    assert.isNull(await usernameOf(bob))
    // Saving your own again changes nothing.
    assert.deepEqual(await UsernameService.claim(ada, '@Ada'), { ok: true, username: 'ada' })

    // Even past the service, the index allows one account per name.
    await assert.rejects(() => db.from('users').where('id', bob.id).update({ username: 'ada' }))
    // Accounts without one are fine side by side.
    await person('Carol')
    assert.lengthOf(await db.from('users').whereNull('username'), 2)
  })

  test('an old name is held for its owner for 30 days, then anyone can take it', async ({
    client,
    assert,
  }) => {
    const ada = await person('Ada', { username: 'ada' })
    const bob = await person('Bob')

    assert.isTrue(await claims(ada, 'ada_l'))
    assert.deepEqual(await UsernameService.claim(bob, 'ada'), {
      ok: false,
      error: 'That username is taken.',
    })
    // Ada can take it back, which ends the hold on it (and holds the other).
    assert.isTrue(await claims(ada, 'ada'))
    const holds = await db.from('username_holds').select('username')
    assert.deepEqual(
      holds.map((h) => h.username),
      ['ada_l']
    )

    const removed = await client
      .post('/settings/messages/username/remove')
      .loginAs(ada)
      .withCsrfToken()
      .redirects(0)
    removed.assertStatus(302)
    removed.assertFlashMessage('success', 'Username removed.')
    assert.isNull(await usernameOf(ada))
    assert.isFalse(await claims(bob, 'ada'))

    await holdsRunOut()
    assert.isTrue(await claims(bob, 'ada'))
    // Holds that ran out are gone, along with whose they were.
    assert.lengthOf(await db.from('username_holds'), 0)
  })

  test(`one account holds at most ${MAX_HOLDS} old names at once`, async ({ assert }) => {
    const ada = await person('Ada', { username: 'ada0' })
    for (let i = 1; i <= MAX_HOLDS; i++) {
      assert.isTrue(await claims(ada, `ada${i}`))
    }
    const refused = await UsernameService.claim(ada, 'someone_new')
    assert.isFalse(refused.ok)
    assert.equal(await usernameOf(ada), `ada${MAX_HOLDS}`)
    // Taking one of hers back is still fine.
    assert.isTrue(await claims(ada, 'ada0'))
  })

  test("a deleted account's name is held for nobody", async ({ assert }) => {
    const ada = await person('Ada', { username: 'ada' })
    const bob = await person('Bob')
    await AccountService.delete(ada)
    const [hold] = await db.from('username_holds')
    assert.equal(hold.username, 'ada')
    assert.isNull(hold.user_id)
    assert.isFalse(await claims(bob, 'ada'))
    await holdsRunOut()
    assert.isTrue(await claims(bob, 'ada'))
  })

  test('only with sign-in on', async ({ client, cleanup }) => {
    cleanup(overrideConfig('chatter.auth.enabled', false))
    const user = await DefaultUserService.create('Ada')
    const response = await client
      .post('/settings/messages/username')
      .loginAs(user)
      .withCsrfToken()
      .form({ username: 'ada' })
      .redirects(0)
    response.assertStatus(404)
  })
})

test.group('Usernames / never for signing in', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  let links: ReturnType<typeof fakeMagicLinks>
  group.each.setup(() => {
    links = fakeMagicLinks()
    return () => links.restore()
  })

  test('the sign-in forms take no username', async ({ client, assert }) => {
    await person('Ada', { username: 'ada', phone: '+12025550123' })
    for (const email of ['@ada', 'ada', 'Ada']) {
      const response = await client
        .post('/login')
        .withCsrfToken()
        .header('referer', '/login')
        .form({ email })
        .redirects(0)
      response.assertStatus(302)
      assert.notEqual(response.header('location'), '/auth/check-email')
    }
    const phone = await client
      .post('/login/phone')
      .withCsrfToken()
      .header('referer', '/login')
      .form({ phone: '@ada' })
      .redirects(0)
    assert.notEqual(phone.header('location'), '/login/code')
    assert.lengthOf(links.sent(), 0)
  })
})

test.group('Usernames / starting a chat', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('a chat started with @username reaches its owner, however it is typed', async ({
    client,
    assert,
  }) => {
    const ada = await TestBrowser.open(client, await person('Ada'))
    const grace = await TestBrowser.open(client, await person('Grace', { username: 'grace' }))
    const id = await ada.chat.start([{ address: '@Grace', label: '@Grace' }], null, 'Hi Grace')
    await grace.chat.catchUp()
    assert.deepEqual(grace.transcript(id), ['Ada Full: Hi Grace'])
  }).timeout(60_000)

  test('lookups look the same whether anyone has the name; nobody is emailed', async ({
    client,
    assert,
  }) => {
    const grace = await person('Grace', { username: 'grace' })
    await TestDevice.create(client, grace)
    const passes = await signedPasses(5)

    const shape = (value: unknown) =>
      JSON.stringify(value, (_, v) => (typeof v === 'string' ? v.length : v)).replaceAll(
        /"id":\d+/g,
        '"id"'
      )
    const real = await anon('door/lookup', { pass: passes[0], address: '@grace' })
    const decoy = await anon('door/lookup', { pass: passes[1], address: '@nobody_here' })
    assert.equal(real.status, 200)
    assert.equal(shape(real.body.bundles[0]), shape(decoy.body.bundles[0]))
    // A lasting decoy, and the same one however the name is typed.
    const again = await anon('door/lookup', { pass: passes[2], address: '@Nobody_Here' })
    assert.deepEqual(again.body, decoy.body)
    // A name that can't exist is refused before any pass is spent.
    const invalid = await anon('door/lookup', { pass: passes[3], address: '@no' })
    assert.equal(invalid.status, 422)

    const invited = await anon('door/invite', {
      pass: passes[4],
      address: '@nobody_here',
      ref: 'r'.repeat(22),
      envelopes: [{ deviceId: decoy.body.bundles[0].deviceId, body: 'hello' }],
    })
    assert.equal(invited.status, 200)
    assert.lengthOf(await db.from('invite_emails'), 0)
  })

  test('whoever takes an unclaimed name within 30 days gets the message', async ({
    client,
    assert,
  }) => {
    const ada = await TestBrowser.open(client, await person('Ada'))
    const id = await ada.chat.start([{ address: '@bob', label: '@bob' }], null, 'Join me!')
    assert.lengthOf(await db.from('chat_invitations'), 1)

    const user = await person('Bob')
    const bob = await TestBrowser.open(client, user)
    assert.isTrue(await claims(user, 'bob'))
    ada.offset = 31_000 // Ada's next look for people who haven't joined
    await ada.chat.catchUp()
    await bob.chat.catchUp()
    assert.deepEqual(bob.transcript(id), ['Ada Full: Join me!'])
  }).timeout(60_000)

  test('proofs vouch for the username, so it can be allowlisted', async ({ client, assert }) => {
    const ada = await person('Ada', { username: 'ada' })
    assert.include(AddressProofService.issue(ada, { ed: 'e', pq: 'p' }).hashes, addressHash('@ada'))

    const adaBrowser = await TestBrowser.open(client, ada)
    await adaBrowser.chat.catchUp()
    const grace = await TestBrowser.open(client, await person('Grace'))
    await grace.chat.catchUp()
    await User.query().where('id', grace.device.user.id).update({ messageRequests: 'block' })
    await grace.chat.setAllowlist(['@Ada'])
    assert.deepEqual(grace.chat.allowlist(), ['@ada'])

    const id = await adaBrowser.chat.start(
      [{ address: 'grace@example.com', label: 'grace@example.com' }],
      null,
      'Hello'
    )
    await grace.chat.catchUp()
    assert.isUndefined(grace.chat.record(id).request)
    assert.deepEqual(grace.transcript(id), ['Ada Full: Hello'])
  }).timeout(60_000)
})
