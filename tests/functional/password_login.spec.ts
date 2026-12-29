import { test } from '@japa/runner'
import User from '#models/user'
import {
  TEST_PASSWORD,
  assertRedirect,
  fakeMagicLinks,
  givePassword,
  passwordProof,
  withSignIn,
} from '#tests/helpers'

const EMAIL = 'ada@example.com'
// The password step reads the email the entry step stored in the session.
const fromEntry = (email = EMAIL) => ({ 'auth.email': email })

async function adaWithPassword() {
  return givePassword(await User.create({ email: EMAIL, fullName: 'Ada' }))
}

/** Posts a signature the way the password page does. */
function postLogin(
  client: any,
  session: Record<string, unknown>,
  body: Record<string, unknown>,
  email = EMAIL
) {
  return client
    .post('/login/password')
    .withSession({ ...fromEntry(email), ...session })
    .header('referrer', '/login/password')
    .json(body)
    .withCsrfToken()
    .redirects(0)
}

test.group('Password login', (group) => {
  withSignIn(group)

  test('the password step needs an email, shows a fresh challenge and offers a link', async ({
    client,
    assert,
    cleanup,
  }) => {
    assertRedirect(await client.get('/login/password').redirects(0), '/login')

    const first = await client.get('/login/password').withSession(fromEntry()).accept('json')
    first.assertBodyContains({ via: 'email', identifier: EMAIL, passwordId: EMAIL })
    const nonce = first.body().challenge.nonce
    assert.match(nonce, /^[A-Za-z0-9_-]{43}$/)
    const second = await client.get('/login/password').withSession(fromEntry()).accept('json')
    assert.notEqual(second.body().challenge.nonce, nonce)

    // "Email me a link instead" sends a login link.
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await adaWithPassword()
    const response = await client
      .post('/login/link')
      .withSession(fromEntry())
      .withCsrfToken()
      .redirects(0)
    assertRedirect(response, '/auth/check-email')
    assert.equal(links.sent()[0].purpose, 'login')
  })

  test('a signature from the right password signs in once; a replay is rejected', async ({
    client,
    assert,
  }) => {
    await adaWithPassword()
    const { session, signature } = await passwordProof(EMAIL, TEST_PASSWORD, 'login')

    const first = await postLogin(client, session, { signature })
    assertRedirect(first, '/chats')
    assert.exists(first.session('auth_web'))
    first.assertSessionMissing('auth.email')
    first.assertSessionMissing('auth.challenge.login')

    // Even sending the old session back (as with a replayed session cookie)
    // fails: the nonce was deleted from the database when it was used.
    const replay = await postLogin(client, session, { signature })
    assert.notExists(replay.session('auth_web'))
    replay.assertFlashMessage('error')
  })

  test('wrong, expired or misused proofs never sign in, and fail alike for any account', async ({
    client,
    assert,
  }) => {
    await adaWithPassword()
    await User.create({ email: 'passwordless@example.com', fullName: 'L' })

    // Unknown, passwordless and wrong-password fail the same way.
    for (const email of ['nobody@example.com', 'passwordless@example.com', EMAIL]) {
      const { session, signature } = await passwordProof(email, 'wrong-password', 'login')
      const response = await postLogin(client, session, { signature }, email)
      assertRedirect(response, '/login/password')
      response.assertFlashMessage('error')
      assert.notExists(response.session('auth_web'))
    }

    const expired = await passwordProof(EMAIL, TEST_PASSWORD, 'login', { expired: true })
    const late = await postLogin(client, expired.session, { signature: expired.signature })
    assert.notExists(late.session('auth_web'))

    // A 'confirm' signature, sent with a valid 'login' nonce in the session.
    const confirm = await passwordProof(EMAIL, TEST_PASSWORD, 'confirm')
    const login = await passwordProof(EMAIL, TEST_PASSWORD, 'login')
    const misused = await postLogin(client, login.session, { signature: confirm.signature })
    assert.notExists(misused.session('auth_web'))

    // The password itself is never accepted.
    const plain = await passwordProof(EMAIL, TEST_PASSWORD, 'login')
    const sent = await postLogin(client, plain.session, { password: TEST_PASSWORD })
    sent.assertStatus(302)
    assert.notExists(sent.session('auth_web'))
  })

  test('after changing the email, the password still goes with the one signed up with', async ({
    client,
    assert,
  }) => {
    const ada = await adaWithPassword()
    ada.email = 'new@example.com'
    await ada.save()

    // The page can't tell without revealing the account: it's the same as for anyone.
    for (const email of ['new@example.com', 'nobody@example.com']) {
      const page = await client
        .get('/login/password')
        .withSession(fromEntry(email))
        .accept('json')
      page.assertBodyContains({ passwordId: email, signedUpWith: null, canEmailLink: true })
    }

    const typed = await passwordProof('new@example.com', TEST_PASSWORD, 'login')
    const refused = await postLogin(
      client,
      typed.session,
      { signature: typed.signature },
      'new@example.com'
    )
    assert.notExists(refused.session('auth_web'))

    const first = await passwordProof(EMAIL, TEST_PASSWORD, 'login')
    const done = await postLogin(
      client,
      first.session,
      { signature: first.signature },
      'new@example.com'
    )
    assertRedirect(done, '/chats')
    assert.equal(done.session('auth_web'), ada.id)
  })

  test('logout (even before naming the account) forgets the email and any challenge', async ({
    client,
  }) => {
    // No name yet: an account still on the name step can log out too.
    const user = await User.create({ email: EMAIL })
    const { session } = await passwordProof(EMAIL, TEST_PASSWORD, 'confirm')

    const response = await client
      .post('/logout')
      .loginAs(user)
      .withSession({ ...fromEntry(), ...session })
      .withCsrfToken()
      .redirects(0)

    assertRedirect(response, '/login')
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
