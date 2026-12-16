import { test } from '@japa/runner'
import User from '#models/user'
import DefaultUserService from '#services/default_user_service'
import {
  assertRedirect,
  changePasswordRequest,
  enableTwoFactor,
  givePassword,
  overrideConfig,
  recentlyConfirmed,
  totpCode,
  resetDatabase,
} from '#tests/helpers'

// The session version a session was created with (see SessionVersionService).
const atVersion = (version: number) => ({ 'auth.session_version': version })

test.group('Signing out other sessions', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('changing the password or 2FA signs out other sessions, not this one', async ({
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

    // Regenerating recovery codes and turning 2FA off do the same.
    await user.refresh()
    const { secret } = await enableTwoFactor(user)
    const regenerated = await client
      .post('/settings/security/two-factor/recovery-codes')
      .loginAs(user)
      .withSession(recentlyConfirmed(atVersion(1)))
      .form({ code: totpCode(secret, 1) })
      .withCsrfToken()
      .accept('json')
    await user.refresh()
    assert.equal(user.sessionVersion, 2)

    // The next authenticator code isn't valid yet, so use a new recovery code.
    const [recoveryCode] = regenerated.body().recoveryCodes as string[]
    await client
      .post('/settings/security/two-factor/disable')
      .loginAs(user)
      .withSession(recentlyConfirmed(atVersion(2)))
      .form({ code: recoveryCode })
      .withCsrfToken()
      .redirects(0)
    await user.refresh()
    assert.equal(user.sessionVersion, 3)

    const stale = await client.get('/chats').loginAs(user).withSession(atVersion(2)).redirects(0)
    assertRedirect(stale, '/login')
  })
})

test.group('Accounts stay in their own mode', (group) => {
  group.each.setup(resetDatabase)

  test('each mode signs out the accounts of the other mode', async ({
    client,
    assert,
    cleanup,
  }) => {
    const fallback = await DefaultUserService.create('Default')
    const real = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    // With auth enabled, the default account is signed out.
    cleanup(overrideConfig('chatter.auth.enabled', true))
    assertRedirect(await client.get('/chats').loginAs(fallback).redirects(0), '/login')

    // With auth disabled, a real account is signed out for the default one.
    // (The cleanup above restores the original value afterward.)
    overrideConfig('chatter.auth.enabled', false)
    const response = await client.get('/chats').loginAs(real).redirects(0)
    response.assertStatus(200)
    assert.equal(response.session('auth_web'), fallback.id)
  })
})
