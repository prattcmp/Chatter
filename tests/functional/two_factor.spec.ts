import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import User from '#models/user'
import MagicLinkService from '#services/magic_link_service'
import TwoFactorService from '#services/two_factor_service'
import {
  assertNext,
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

// A sign-in waiting for its 2FA code, as SignInService stores it.
const pendingFor = (user: User, minutes = 10) => ({
  'auth.pending': {
    userId: user.id,
    redirectRoute: 'chats',
    expiresAt: DateTime.now().plus({ minutes }).toISO(),
  },
})

test.group('Two-factor sign-in', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('password and magic-link sign-ins stop at the code step without logging in', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    const user = await givePassword(
      await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    )
    await enableTwoFactor(user)
    const { session, signature } = await passwordProof(user.email!, 'secret-password', 'login')

    const password = await client
      .post('/login/password')
      .withSession({ 'auth.email': 'ada@example.com', ...session })
      .json({ signature })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(password, '/login/verify')
    assert.notExists(password.session('auth_web'))
    assert.exists(password.session('auth.pending'))

    await MagicLinkService.send(user.email!, 'login', user)
    const magic = await redeemMagicLink(client, links.lastPath())
    assertRedirect(magic, '/login/verify')
    assert.notExists(magic.session('auth_web'))
  })

  test('an app code or a recovery code completes the sign-in; an expired one starts over', async ({
    client,
    assert,
  }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { secret, recoveryCodes } = await enableTwoFactor(user)
    const verify = (code: string) =>
      client
        .post('/login/verify')
        .withSession(pendingFor(user))
        .form({ code })
        .withCsrfToken()
        .redirects(0)

    const app = await verify(totpCode(secret, 1))
    assertRedirect(app, '/chats')
    assert.exists(app.session('auth_web'))
    app.assertSessionMissing('auth.pending')

    const recovery = await verify(recoveryCodes[0])
    assertRedirect(recovery, '/chats')
    assert.exists(recovery.session('auth_web'))

    const expired = await client.get('/login/verify').withSession(pendingFor(user, -1)).redirects(0)
    assertRedirect(expired, '/login')
    const missing = await client.get('/login/verify').redirects(0)
    assertRedirect(missing, '/login')
  })

  test('a wrong code is rejected, 5 times, then 429', async ({ client, assert }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await enableTwoFactor(user)

    const attempt = () =>
      client
        .post('/login/verify')
        .withSession(pendingFor(user))
        .header('referrer', '/login/verify')
        .form({ code: '000000' })
        .withCsrfToken()
        .redirects(0)

    for (let i = 0; i < 5; i++) {
      const rejected = await attempt()
      assertRedirect(rejected, '/login/verify')
      assert.notExists(rejected.session('auth_web'))
    }
    const blocked = await attempt()
    blocked.assertStatus(429)
  })
})

test.group('Security settings', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('shows the status; turning on 2FA and regenerating recovery codes need a code', async ({
    client,
    assert,
  }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    const status = await client.get('/settings/security').loginAs(user).accept('json')
    status.assertBodyContains({ hasPassword: false, hasTwoFactor: false })

    // Starting setup stores the secret in the session; the page shows it as a QR code.
    const setup = await client
      .get('/settings/security/two-factor')
      .loginAs(user)
      .withSession(recentlyConfirmed())
      .accept('json')
    assert.properties(setup.body(), ['qrSvg', 'manualKey'])
    const secret = setup.session('two_factor.pending_secret') as string

    const enabled = await client
      .post('/settings/security/two-factor')
      .loginAs(user)
      .withSession(recentlyConfirmed({ 'two_factor.pending_secret': secret }))
      .form({ code: totpCode(secret) })
      .withCsrfToken()
      .accept('json')
    assertNext(enabled, '/settings/security/recovery-codes')
    const oldCodes = enabled.body().recoveryCodes as string[]
    assert.lengthOf(oldCodes, 8)
    await user.refresh()
    assert.isTrue(user.hasTwoFactor)

    const regenerate = (code: string) =>
      client
        .post('/settings/security/two-factor/recovery-codes')
        .loginAs(user)
        // Turning 2FA on signed out other sessions; continue as one signed in since.
        .withSession(recentlyConfirmed({ 'auth.session_version': user.sessionVersion }))
        .header('referrer', '/settings/security')
        .form({ code })
        .withCsrfToken()
        .accept('json')

    // A wrong code changes nothing.
    await regenerate('000000').redirects(0)
    const regenerated = await regenerate(totpCode(secret, 1))
    assertNext(regenerated, '/settings/security/recovery-codes')
    const newCodes = regenerated.body().recoveryCodes as string[]
    assert.lengthOf(newCodes, 8)
    await user.refresh()
    assert.isFalse(await TwoFactorService.verify(user, oldCodes[0]))
    assert.isTrue(await TwoFactorService.verify(user, newCodes[0]))
  })

  test('turning off 2FA needs a valid code', async ({ client, assert }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { secret } = await enableTwoFactor(user)
    const disable = (code: string) =>
      client
        .post('/settings/security/two-factor/disable')
        .loginAs(user)
        .withSession(recentlyConfirmed())
        .header('referrer', '/settings/security')
        .form({ code })
        .withCsrfToken()
        .redirects(0)

    await disable('000000')
    await user.refresh()
    assert.isTrue(user.hasTwoFactor)

    assertRedirect(await disable(totpCode(secret, 1)), '/settings/security')
    await user.refresh()
    assert.isFalse(user.hasTwoFactor)
  })

  test('changing the password needs the current one', async ({ client, assert }) => {
    const user = await givePassword(
      await User.create({ email: 'ada@example.com', fullName: 'Ada' }),
      'old-password'
    )
    const change = async (currentPassword: string | null) => {
      const request = await changePasswordRequest(user.email!, currentPassword, 'new-password')
      return client
        .post('/settings/security/password')
        .loginAs(user)
        .withSession(recentlyConfirmed(request.session))
        .header('referrer', '/settings/security')
        .json(request.body)
        .withCsrfToken()
        .redirects(0)
    }

    await change('wrong-password')
    assert.isTrue(await passwordIs(user, 'old-password'))

    // Leaving out the current password's signature doesn't work either.
    await change(null)
    assert.isTrue(await passwordIs(user, 'old-password'))

    await change('old-password')
    assert.isTrue(await passwordIs(user, 'new-password'))
  })
})
