import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import DefaultUserService from '#services/default_user_service'
import {
  assertRedirect,
  changePasswordRequest,
  enableTwoFactor,
  givePassword,
  overrideConfig,
  passwordProof,
  recentlyConfirmed,
  totpCode,
} from '#tests/helpers'

// The session version a session was created with (see SessionVersionService).
const atVersion = (version: number) => ({ 'auth.session_version': version })

test.group('Signing out other sessions', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('changing the password signs out other sessions, not this one', async ({
    client,
    assert,
  }) => {
    const user = await givePassword(
      await User.create({ email: 'ada@example.com', fullName: 'Ada' }),
      'old-password'
    )
    const { session, body } = await changePasswordRequest(
      user.email!,
      'old-password',
      'new-password'
    )

    const change = await client
      .post('/settings/security/password')
      .loginAs(user)
      .withSession(recentlyConfirmed({ ...atVersion(0), ...session }))
      .json(body)
      .withCsrfToken()
      .redirects(0)

    // This session was moved to the new version, so it stays signed in.
    const newVersion = change.session('auth.session_version')
    assert.equal(newVersion, 1)
    const current = await client
      .get('/chats')
      .loginAs(user)
      .withSession(atVersion(newVersion))
      .redirects(0)
    current.assertStatus(200)

    // Any other session still holds the old version and is signed out.
    const other = await client.get('/chats').loginAs(user).withSession(atVersion(0)).redirects(0)
    assertRedirect(other, '/login')
  })

  test('turning 2FA on, off, or regenerating codes signs out other sessions', async ({
    client,
    assert,
  }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { secret } = await enableTwoFactor(user)

    const regenerated = await client
      .post('/settings/security/two-factor/recovery-codes')
      .loginAs(user)
      .withSession(recentlyConfirmed())
      .form({ code: totpCode(secret, 1) })
      .withCsrfToken()
      .withInertia()
    await user.refresh()
    assert.equal(user.sessionVersion, 1)

    // The next authenticator code isn't valid yet, so use a new recovery code.
    const [recoveryCode] = regenerated.body().props.recoveryCodes as string[]
    await client
      .post('/settings/security/two-factor/disable')
      .loginAs(user)
      .withSession(recentlyConfirmed(atVersion(1)))
      .form({ code: recoveryCode })
      .withCsrfToken()
      .redirects(0)
    await user.refresh()
    assert.equal(user.sessionVersion, 2)

    const stale = await client.get('/chats').loginAs(user).withSession(atVersion(1)).redirects(0)
    assertRedirect(stale, '/login')
  })
})

test.group('Accounts stay in their own mode', (group) => {
  group.each.setup(() => testUtils.db().truncate())

  test('with auth enabled, the default account is signed out', async ({ client, cleanup }) => {
    cleanup(overrideConfig('chatter.auth.enabled', true))
    const user = await DefaultUserService.create('Ada')

    const response = await client.get('/chats').loginAs(user).redirects(0)
    assertRedirect(response, '/login')
  })

  test('with auth disabled, a real account is signed out for the default one', async ({
    client,
    assert,
    cleanup,
  }) => {
    cleanup(overrideConfig('chatter.auth.enabled', false))
    const real = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const fallback = await DefaultUserService.create('Default')

    const response = await client.get('/chats').loginAs(real).redirects(0)

    response.assertStatus(200)
    // The session now belongs to the default account, not the real one.
    assert.equal(response.session('auth_web'), fallback.id)
  })
})

test.group('Password step', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('fails the same way for unknown, passwordless and wrong-password', async ({
    client,
    assert,
  }) => {
    await givePassword(await User.create({ email: 'password@example.com', fullName: 'P' }))
    await User.create({ email: 'passwordless@example.com', fullName: 'L' })

    for (const email of [
      'nobody@example.com',
      'passwordless@example.com',
      'password@example.com',
    ]) {
      const { session, signature } = await passwordProof(email, 'wrong-password', 'login')
      const response = await client
        .post('/login/password')
        .withSession({ 'auth.email': email, ...session })
        .header('referrer', '/login/password')
        .json({ signature })
        .withCsrfToken()
        .redirects(0)

      assertRedirect(response, '/login/password')
      response.assertFlashMessage('error')
      assert.notExists(response.session('auth_web'))
    }
  })
})
