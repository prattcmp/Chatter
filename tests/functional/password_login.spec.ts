import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import {
  TEST_PASSWORD,
  assertRedirect,
  fakeMagicLinks,
  givePassword,
  overrideConfig,
  passwordProof,
} from '#tests/helpers'

const EMAIL = 'ada@example.com'
// The password step reads the email the entry step stored in the session.
const fromEntry = { 'auth.email': EMAIL }

async function adaWithPassword() {
  return givePassword(await User.create({ email: EMAIL, fullName: 'Ada' }))
}

/** Posts a signature the way the password page does. */
function postLogin(client: any, session: Record<string, unknown>, body: Record<string, unknown>) {
  return client
    .post('/login/password')
    .withSession({ ...fromEntry, ...session })
    .header('referrer', '/login/password')
    .json(body)
    .withCsrfToken()
    .redirects(0)
}

test.group('Password login', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('the password step needs an email from the entry step', async ({ client }) => {
    const response = await client.get('/login/password').redirects(0)
    assertRedirect(response, '/login')
  })

  test('shows the email and a fresh one-time challenge', async ({ client, assert }) => {
    const first = await client.get('/login/password').withSession(fromEntry).withInertia()
    first.assertInertiaComponent('auth/password')
    first.assertInertiaPropsContains({ via: 'email', identifier: EMAIL, passwordId: EMAIL })
    const nonce = first.inertiaProps.challenge.nonce
    assert.match(nonce, /^[A-Za-z0-9_-]{43}$/)

    const second = await client.get('/login/password').withSession(fromEntry).withInertia()
    assert.notEqual(second.inertiaProps.challenge.nonce, nonce)
  })

  test('a signature from the right password signs in', async ({ client, assert }) => {
    await adaWithPassword()
    const { session, signature } = await passwordProof(EMAIL, TEST_PASSWORD, 'login')

    const response = await postLogin(client, session, { signature })

    assertRedirect(response, '/chats')
    assert.exists(response.session('auth_web'))
    response.assertSessionMissing('auth.email')
    response.assertSessionMissing('auth.challenge.login')
  })

  test('a wrong password is rejected', async ({ client, assert }) => {
    await adaWithPassword()
    const { session, signature } = await passwordProof(EMAIL, 'wrong-password', 'login')

    const response = await postLogin(client, session, { signature })

    response.assertStatus(302)
    response.assertFlashMessage('error')
    assert.notExists(response.session('auth_web'))
  })

  test('a replayed signature is rejected: the nonce is spent', async ({ client, assert }) => {
    await adaWithPassword()
    const { session, signature } = await passwordProof(EMAIL, TEST_PASSWORD, 'login')

    const first = await postLogin(client, session, { signature })
    assert.exists(first.session('auth_web'))
    first.assertSessionMissing('auth.challenge.login')

    // Even sending the old session back (as with a replayed session cookie)
    // fails: the nonce was deleted from the database when it was used.
    const replay = await postLogin(client, session, { signature })
    assert.notExists(replay.session('auth_web'))
    replay.assertFlashMessage('error')
  })

  test('an expired challenge is rejected', async ({ client, assert }) => {
    await adaWithPassword()
    const { session, signature } = await passwordProof(EMAIL, TEST_PASSWORD, 'login', {
      expired: true,
    })

    const response = await postLogin(client, session, { signature })
    assert.notExists(response.session('auth_web'))
  })

  test('a signature made to confirm a change cannot sign in', async ({ client, assert }) => {
    await adaWithPassword()
    const confirm = await passwordProof(EMAIL, TEST_PASSWORD, 'confirm')
    const login = await passwordProof(EMAIL, TEST_PASSWORD, 'login')

    // The 'confirm' signature, sent with a valid 'login' nonce in the session.
    const response = await postLogin(client, login.session, { signature: confirm.signature })
    assert.notExists(response.session('auth_web'))
  })

  test('the password itself is never accepted', async ({ client, assert }) => {
    await adaWithPassword()
    const { session } = await passwordProof(EMAIL, TEST_PASSWORD, 'login')

    const response = await postLogin(client, session, { password: TEST_PASSWORD })
    response.assertStatus(302)
    assert.notExists(response.session('auth_web'))
  })

  test('a passwordless account is rejected instead of erroring', async ({ client, assert }) => {
    await User.create({ email: EMAIL, fullName: 'Ada' })
    const { session, signature } = await passwordProof(EMAIL, TEST_PASSWORD, 'login')

    const response = await postLogin(client, session, { signature })

    response.assertStatus(302)
    assert.notExists(response.session('auth_web'))
  })

  test('"email me a link instead" sends a login link', async ({ client, assert, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await adaWithPassword()

    const response = await client
      .post('/login/link')
      .withSession(fromEntry)
      .withCsrfToken()
      .redirects(0)

    assertRedirect(response, '/auth/check-email')
    assert.equal(links.sent()[0].purpose, 'login')
  })

  test('logout returns to the entry page', async ({ client }) => {
    const user = await User.create({ email: EMAIL, fullName: 'Ada' })

    const response = await client.post('/logout').loginAs(user).withCsrfToken().redirects(0)
    assertRedirect(response, '/login')
  })

  test('logout forgets the email and any challenge', async ({ client }) => {
    const user = await User.create({ email: EMAIL, fullName: 'Ada' })
    const { session } = await passwordProof(EMAIL, TEST_PASSWORD, 'confirm')

    const response = await client
      .post('/logout')
      .loginAs(user)
      .withSession({ ...fromEntry, ...session })
      .withCsrfToken()
      .redirects(0)

    response.assertSessionMissing('auth.email')
    response.assertSessionMissing('auth.challenge.confirm')
  })

  test('allows 5 password attempts, then responds 429', async ({ client }) => {
    await adaWithPassword()
    const { signature } = await passwordProof(EMAIL, 'wrong-password', 'login')

    const attempt = async () => {
      const { session } = await passwordProof(EMAIL, 'wrong-password', 'login')
      return postLogin(client, session, { signature })
    }

    for (let i = 0; i < 5; i++) {
      const allowed = await attempt()
      allowed.assertStatus(302)
    }
    const blocked = await attempt()
    blocked.assertStatus(429)
  })
})
