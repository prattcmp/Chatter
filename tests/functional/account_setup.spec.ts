import { test } from '@japa/runner'
import User from '#models/user'
import {
  assertRedirect,
  enableTwoFactor,
  overrideConfig,
  recentlyConfirmed,
  resetDatabase,
} from '#tests/helpers'

/**
 * The optional 2FA step after signing up. Passwords are no longer set here:
 * a first password is created when turning on encryption.
 */
test.group('Account setup', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('only signed-in accounts without 2FA see it; it offers 2FA, never a password', async ({
    client,
    assert,
  }) => {
    assertRedirect(await client.get('/account/setup').redirects(0), '/login')

    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const response = await client.get('/account/setup').loginAs(user).accept('json')
    response.assertBodyContains({ hasTwoFactor: false })
    assert.notProperty(response.body(), 'challenge')
    assert.notProperty(response.body(), 'hasPassword')

    // There is no way to set a password here anymore.
    const post = await client
      .post('/account/setup')
      .loginAs(user)
      .withSession(recentlyConfirmed())
      .json({})
      .withCsrfToken()
      .redirects(0)
    post.assertStatus(404)
    await user.refresh()
    assert.isFalse(user.hasPassword)

    // With 2FA already on, there is nothing to set up.
    await enableTwoFactor(user)
    assertRedirect(await client.get('/account/setup').loginAs(user).redirects(0), '/chats')
  })
})
