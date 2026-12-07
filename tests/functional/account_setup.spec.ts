import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import { assertRedirect, enableTwoFactor, overrideConfig, recentlyConfirmed } from '#tests/helpers'

/**
 * The optional 2FA step after signing up. Passwords are no longer set here:
 * a first password is created when turning on encryption.
 */
test.group('Account setup', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('requires a signed-in user', async ({ client }) => {
    const response = await client.get('/account/setup').redirects(0)
    assertRedirect(response, '/login')
  })

  test('offers 2FA only', async ({ client, assert }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    const response = await client.get('/account/setup').loginAs(user).withInertia()
    response.assertInertiaComponent('auth/setup')
    response.assertInertiaPropsContains({ hasTwoFactor: false })
    assert.notProperty(response.inertiaProps, 'challenge')
    assert.notProperty(response.inertiaProps, 'hasPassword')
  })

  test('there is no way to set a password here anymore', async ({ client, assert }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    const response = await client
      .post('/account/setup')
      .loginAs(user)
      .withSession(recentlyConfirmed())
      .json({})
      .withCsrfToken()
      .redirects(0)

    response.assertStatus(404)
    await user.refresh()
    assert.isFalse(user.hasPassword)
  })

  test('with 2FA already on, there is nothing to set up', async ({ client }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await enableTwoFactor(user)

    const response = await client.get('/account/setup').loginAs(user).redirects(0)
    assertRedirect(response, '/chats')
  })
})
