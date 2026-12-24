import { test } from '@japa/runner'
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
  resetDatabase,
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
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('a stale session must confirm before a security change; a recent sign-in need not', async ({
    client,
    assert,
  }) => {
    const user = await adaWithPassword()

    const stale = await changePassword(client, user, staleSession)
    assertRedirect(stale, '/settings/security/confirm')
    // It remembers where to come back to.
    stale.assertSession('auth.intended', '/settings/security')
    assert.isTrue(await passwordIs(user, 'old-password'))

    const recent = await changePassword(client, user, recentlyConfirmed())
    assertRedirect(recent, '/settings/security')
    assert.isTrue(await passwordIs(user, 'new-password'))
  })

  test('confirming with the password or an authenticator code unlocks changes', async ({
    client,
    assert,
  }) => {
    const user = await adaWithPassword()
    const confirm = (as: User, session: Record<string, unknown>) =>
      client
        .post('/settings/security/confirm')
        .loginAs(as)
        .withSession({ ...staleSession, ...session })
        .header('referrer', '/settings/security/confirm')
        .withCsrfToken()
        .redirects(0)

    const bad = await passwordProof(user.email!, 'wrong-password', 'confirm')
    const wrong = await confirm(user, bad.session).json({ signature: bad.signature })
    assertRedirect(wrong, '/settings/security/confirm')

    const good = await passwordProof(user.email!, 'old-password', 'confirm')
    const right = await confirm(user, {
      'auth.intended': '/settings/security',
      ...good.session,
    }).json({ signature: good.signature })
    assertRedirect(right, '/settings/security')
    assert.isAbove(Number(right.session('auth.confirmed_at')), Date.now() - 60_000)
    // The step itself, which replacing a forgotten password needs.
    right.assertSession('auth.confirmed_by', 'check')

    const grace = await User.create({ email: 'grace@example.com', fullName: 'Grace' })
    const { secret } = await enableTwoFactor(grace)
    const coded = await confirm(grace, {}).form({ code: totpCode(secret, 1) })
    assertRedirect(coded, '/settings/security')
    assert.isAbove(Number(coded.session('auth.confirmed_at')), Date.now() - 60_000)
    coded.assertSession('auth.confirmed_by', 'check')
  })

  test('a passwordless account confirms with an emailed link, with its own request limit', async ({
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

    assertRedirect(await request(ada), '/settings/security/confirm/link')
    assert.equal(links.sent()[0].email, 'ada@example.com')

    // Follow it: a signed-in user must land on a page, not bounce to the home page.
    const landing = await client
      .get('/settings/security/confirm/link')
      .loginAs(ada)
      .withSession(staleSession)
      .accept('json')
    landing.assertStatus(200)
    assert.property(landing.body(), 'resendIn')

    // Using the link signs in again, which counts as confirming (and lifts the cooldown).
    const redeemed = await redeemMagicLink(client, links.lastPath())
    assert.isAbove(Number(redeemed.session('auth.confirmed_at')), Date.now() - 60_000)
    // A confirm link is the "confirm it's you" step, not just a sign-in.
    redeemed.assertSession('auth.confirmed_by', 'check')
    redeemed.assertSessionMissing('auth.confirm_link')

    // Signed-in users behind one IP each get their own limit: Ada uses up hers…
    for (let i = 0; i < 4; i++) {
      const allowed = await request(ada)
      allowed.assertStatus(302)
    }
    const blocked = await request(ada)
    blocked.assertStatus(429)

    // …which doesn't affect Grace. Requests inside the cooldown send nothing.
    const other = await request(grace)
    other.assertStatus(302)
    assert.deepEqual(
      links.sent().map((mail) => mail.email),
      ['ada@example.com', 'ada@example.com', 'grace@example.com']
    )
  })

  test('an ordinary sign-in link confirms only as a sign-in', async ({ client, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    await client.post('/login').form({ email: 'ada@example.com' }).withCsrfToken().redirects(0)
    const redeemed = await redeemMagicLink(client, links.lastPath())
    assertRedirect(redeemed, '/chats')
    // Enough for most security changes, not for replacing a forgotten password.
    redeemed.assertSession('auth.confirmed_by', 'sign-in')
  })
})
