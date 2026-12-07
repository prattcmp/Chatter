import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import MagicLinkService from '#services/magic_link_service'
import TwoFactorService from '#services/two_factor_service'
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

// A sign-in waiting for its 2FA code, as SignInService stores it.
const pendingFor = (user: User, minutes = 10) => ({
  'auth.pending': {
    userId: user.id,
    redirectRoute: 'chats',
    expiresAt: DateTime.now().plus({ minutes }).toISO(),
  },
})

test.group('Two-factor sign-in', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('password sign-in stops at the code step without logging in', async ({ client, assert }) => {
    const user = await givePassword(
      await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    )
    await enableTwoFactor(user)
    const { session, signature } = await passwordProof(user.email!, 'secret-password', 'login')

    const response = await client
      .post('/login/password')
      .withSession({ 'auth.email': 'ada@example.com', ...session })
      .json({ signature })
      .withCsrfToken()
      .redirects(0)

    assertRedirect(response, '/login/verify')
    assert.notExists(response.session('auth_web'))
    assert.exists(response.session('auth.pending'))
  })

  test('magic-link sign-in stops at the code step', async ({ client, assert, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await enableTwoFactor(user)
    await MagicLinkService.send(user.email!, 'login', user)

    const response = await redeemMagicLink(client, links.lastPath())

    assertRedirect(response, '/login/verify')
    assert.notExists(response.session('auth_web'))
  })

  test('a valid code completes the sign-in', async ({ client, assert }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { secret } = await enableTwoFactor(user)

    const response = await client
      .post('/login/verify')
      .withSession(pendingFor(user))
      .form({ code: totpCode(secret, 1) })
      .withCsrfToken()
      .redirects(0)

    assertRedirect(response, '/chats')
    assert.exists(response.session('auth_web'))
    response.assertSessionMissing('auth.pending')
  })

  test('a recovery code completes the sign-in', async ({ client, assert }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { recoveryCodes } = await enableTwoFactor(user)

    const response = await client
      .post('/login/verify')
      .withSession(pendingFor(user))
      .form({ code: recoveryCodes[0] })
      .withCsrfToken()
      .redirects(0)

    assertRedirect(response, '/chats')
    assert.exists(response.session('auth_web'))
  })

  test('a wrong code is rejected', async ({ client, assert }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await enableTwoFactor(user)

    const response = await client
      .post('/login/verify')
      .withSession(pendingFor(user))
      .header('referrer', '/login/verify')
      .form({ code: '000000' })
      .withCsrfToken()
      .redirects(0)

    assertRedirect(response, '/login/verify')
    assert.notExists(response.session('auth_web'))
  })

  test('an expired or missing pending sign-in starts over', async ({ client }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await enableTwoFactor(user)

    const expired = await client.get('/login/verify').withSession(pendingFor(user, -1)).redirects(0)
    assertRedirect(expired, '/login')

    const missing = await client.get('/login/verify').redirects(0)
    assertRedirect(missing, '/login')
  })

  test('allows 5 code attempts, then responds 429', async ({ client }) => {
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
      const allowed = await attempt()
      allowed.assertStatus(302)
    }
    const blocked = await attempt()
    blocked.assertStatus(429)
  })
})

test.group('Security settings', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('shows the account status', async ({ client }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    const response = await client.get('/settings/security').loginAs(user).withInertia()
    response.assertInertiaComponent('settings/security')
    response.assertInertiaPropsContains({ hasPassword: false, hasTwoFactor: false })
  })

  test('turning on 2FA needs a code for the secret being set up', async ({ client, assert }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    // Starting setup stores the secret in the session; the page shows it as a QR code.
    const setup = await client
      .get('/settings/security/two-factor')
      .loginAs(user)
      .withSession(recentlyConfirmed())
      .withInertia()
    setup.assertInertiaComponent('settings/two_factor')
    const secret = setup.session('two_factor.pending_secret') as string

    const response = await client
      .post('/settings/security/two-factor')
      .loginAs(user)
      .withSession(recentlyConfirmed({ 'two_factor.pending_secret': secret }))
      .form({ code: totpCode(secret) })
      .withCsrfToken()
      .withInertia()

    response.assertInertiaComponent('settings/recovery_codes')
    const codes = response.body().props.recoveryCodes as string[]
    assert.lengthOf(codes, 8)
    await user.refresh()
    assert.isTrue(user.hasTwoFactor)
  })

  test('turning off 2FA needs a valid code', async ({ client, assert }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { secret } = await enableTwoFactor(user)

    await client
      .post('/settings/security/two-factor/disable')
      .loginAs(user)
      .withSession(recentlyConfirmed())
      .header('referrer', '/settings/security')
      .form({ code: '000000' })
      .withCsrfToken()
      .redirects(0)
    await user.refresh()
    assert.isTrue(user.hasTwoFactor)

    const response = await client
      .post('/settings/security/two-factor/disable')
      .loginAs(user)
      .withSession(recentlyConfirmed())
      .form({ code: totpCode(secret, 1) })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(response, '/settings/security')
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

  test('a passwordless account can set a first password', async ({ client, assert }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const request = await changePasswordRequest(user.email!, null, 'new-password')

    await client
      .post('/settings/security/password')
      .loginAs(user)
      .withSession(recentlyConfirmed(request.session))
      .json(request.body)
      .withCsrfToken()
      .redirects(0)

    assert.isTrue(await passwordIs(user, 'new-password'))
  })
})

test.group('Two-factor routes with auth disabled', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', false))

  test('respond 404', async ({ client }) => {
    const user = await User.create({ email: 'default@chatter.local', fullName: 'Ada' })

    for (const url of ['/login/verify', '/settings/security', '/account/setup']) {
      const response = await client.get(url).loginAs(user).redirects(0)
      response.assertStatus(404)
    }
  })
})

test.group('Regenerating recovery codes', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('needs a valid code, and replaces the old codes', async ({ client, assert }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { secret, recoveryCodes: oldCodes } = await enableTwoFactor(user)

    // A wrong code changes nothing.
    await client
      .post('/settings/security/two-factor/recovery-codes')
      .loginAs(user)
      .withSession(recentlyConfirmed())
      .header('referrer', '/settings/security')
      .form({ code: '000000' })
      .withCsrfToken()
      .redirects(0)

    const response = await client
      .post('/settings/security/two-factor/recovery-codes')
      .loginAs(user)
      .withSession(recentlyConfirmed())
      .form({ code: totpCode(secret, 1) })
      .withCsrfToken()
      .withInertia()

    response.assertInertiaComponent('settings/recovery_codes')
    const newCodes = response.body().props.recoveryCodes as string[]
    assert.lengthOf(newCodes, 8)

    await user.refresh()
    assert.isFalse(await TwoFactorService.verify(user, oldCodes[0]))
    assert.isTrue(await TwoFactorService.verify(user, newCodes[0]))
  })
})
