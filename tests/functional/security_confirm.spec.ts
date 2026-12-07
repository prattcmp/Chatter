import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import {
  assertRedirect,
  changePasswordRequest,
  enableTwoFactor,
  fakeMagicLinks,
  givePassword,
  overrideConfig,
  passwordIs,
  passwordProof,
  recentlyConfirmed,
  redeemMagicLink,
  totpCode,
} from '#tests/helpers'

// A sign-in older than the 10-minute window.
const staleSession = { 'auth.confirmed_at': Date.now() - 60 * 60_000 }

async function changePassword(client: any, user: User, session: Record<string, unknown>) {
  const change = await changePasswordRequest(user.email!, 'old-password', 'new-password')
  return client
    .post('/settings/security/password')
    .loginAs(user)
    .withSession({ ...session, ...change.session })
    .header('referrer', '/settings/security')
    .json(change.body)
    .withCsrfToken()
    .redirects(0)
}

const adaWithPassword = async () =>
  givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada' }), 'old-password')

/**
 * Security changes need a recent sign-in or a fresh "confirm it's you", so a
 * borrowed or stolen session alone can't make them.
 */
test.group("Confirm it's you", (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('a stale session is asked to confirm before a security change', async ({
    client,
    assert,
  }) => {
    const user = await adaWithPassword()

    const response = await changePassword(client, user, staleSession)

    assertRedirect(response, '/settings/security/confirm')
    // It remembers where to come back to.
    response.assertSession('auth.intended', '/settings/security')
    await user.refresh()
    assert.isTrue(await passwordIs(user, 'old-password'))
  })

  test('a recent sign-in can make security changes directly', async ({ client, assert }) => {
    const user = await adaWithPassword()

    const response = await changePassword(client, user, recentlyConfirmed())

    assertRedirect(response, '/settings/security')
    await user.refresh()
    assert.isTrue(await passwordIs(user, 'new-password'))
  })

  test('confirming with the password unlocks changes and returns to the page', async ({
    client,
    assert,
  }) => {
    const user = await adaWithPassword()

    const bad = await passwordProof(user.email!, 'wrong-password', 'confirm')
    const wrong = await client
      .post('/settings/security/confirm')
      .loginAs(user)
      .withSession({ ...staleSession, ...bad.session })
      .header('referrer', '/settings/security/confirm')
      .json({ signature: bad.signature })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(wrong, '/settings/security/confirm')

    const good = await passwordProof(user.email!, 'old-password', 'confirm')
    const right = await client
      .post('/settings/security/confirm')
      .loginAs(user)
      .withSession({ ...staleSession, 'auth.intended': '/settings/security', ...good.session })
      .json({ signature: good.signature })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(right, '/settings/security')
    assert.exists(right.session('auth.confirmed_at'))
    assert.isAbove(Number(right.session('auth.confirmed_at')), Date.now() - 60_000)
  })

  test('confirming with an authenticator code works too', async ({ client, assert }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { secret } = await enableTwoFactor(user)

    const response = await client
      .post('/settings/security/confirm')
      .loginAs(user)
      .withSession(staleSession)
      .form({ code: totpCode(secret, 1) })
      .withCsrfToken()
      .redirects(0)

    assertRedirect(response, '/settings/security')
    assert.isAbove(Number(response.session('auth.confirmed_at')), Date.now() - 60_000)
  })

  test('a passwordless account confirms with an emailed link', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    const sent = await client
      .post('/settings/security/confirm/link')
      .loginAs(user)
      .withSession(staleSession)
      .withCsrfToken()
      .redirects(0)
    assertRedirect(sent, '/settings/security/confirm/link')
    assert.equal(links.sent()[0].email, 'ada@example.com')

    // Follow it: a signed-in user must land on a page, not bounce to the home page.
    const landing = await client
      .get('/settings/security/confirm/link')
      .loginAs(user)
      .withSession(staleSession)
      .withInertia()
    landing.assertStatus(200)
    landing.assertInertiaComponent('settings/confirm_link_sent')

    // Using the link signs in again, which counts as confirming.
    const redeemed = await redeemMagicLink(client, links.lastPath())
    assert.isAbove(Number(redeemed.session('auth.confirmed_at')), Date.now() - 60_000)
  })

  test('signed-in users behind one IP each get their own confirm-link limit', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const grace = await User.create({ email: 'grace@example.com', fullName: 'Grace' })

    const request = (user: User) =>
      client
        .post('/settings/security/confirm/link')
        .loginAs(user)
        .withSession(staleSession)
        .withCsrfToken()
        .redirects(0)

    // Ada uses up her limit…
    for (let i = 0; i < 5; i++) {
      const allowed = await request(ada)
      allowed.assertStatus(302)
    }
    const blocked = await request(ada)
    blocked.assertStatus(429)

    // …which doesn't affect Grace.
    const other = await request(grace)
    other.assertStatus(302)
    assert.deepEqual(
      links.sent().map((mail) => mail.email),
      ['ada@example.com', 'grace@example.com']
    )
  })
})

test.group('Link request cap per IP', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('allows 20 link requests per hour from one IP, across all emails', async ({
    client,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    // A different email each time, so only the per-IP cap can stop it.
    const request = (i: number) =>
      client
        .post('/login')
        .form({ email: `person${i}@example.com` })
        .withCsrfToken()
        .redirects(0)

    for (let i = 0; i < 20; i++) {
      const allowed = await request(i)
      allowed.assertStatus(302)
    }
    const blocked = await request(20)
    blocked.assertStatus(429)
  })
})
