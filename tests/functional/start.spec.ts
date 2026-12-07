import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import { assertRedirect, overrideConfig } from '#tests/helpers'

/**
 * /start with auth enabled: shown while the account has no name, so the name
 * is confirmed once, on the first sign-in.
 * (The auth-disabled /start flow is covered in auth_disabled.spec.ts.)
 */
test.group('Name step (auth enabled)', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('signed-out visitors are sent to sign in', async ({ client }) => {
    const response = await client.get('/start').redirects(0)
    assertRedirect(response, '/login')
  })

  test('accounts with a name skip the name step', async ({ client }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    const response = await client.get('/start').loginAs(user).redirects(0)
    assertRedirect(response, '/chats')
  })

  test('accounts without a name see the step', async ({ client }) => {
    const user = await User.create({ email: 'ada@example.com' })

    const response = await client.get('/start').loginAs(user).withInertia()

    response.assertInertiaComponent('auth/name')
    response.assertInertiaPropsContains({ fullName: '' })
  })

  test("a social provider's name prefills the field", async ({ client }) => {
    const user = await User.create({ email: 'ada@example.com' })

    const response = await client
      .get('/start')
      .loginAs(user)
      .withSession({ 'auth.suggested_name': 'Ada Lovelace' })
      .withInertia()

    response.assertInertiaPropsContains({ fullName: 'Ada Lovelace' })
  })

  test('saving the name continues to the optional setup step', async ({ client, assert }) => {
    const user = await User.create({ email: 'ada@example.com' })

    const response = await client
      .post('/start')
      .loginAs(user)
      .withSession({ 'auth.suggested_name': 'Ada' })
      .form({ fullName: 'Ada Lovelace' })
      .withCsrfToken()
      .redirects(0)

    assertRedirect(response, '/account/setup')
    response.assertSessionMissing('auth.suggested_name')
    await user.refresh()
    assert.equal(user.fullName, 'Ada Lovelace')
  })

  test('the name cannot be changed here once it is set', async ({ client, assert }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    const response = await client
      .post('/start')
      .loginAs(user)
      .form({ fullName: 'Someone else' })
      .withCsrfToken()
      .redirects(0)

    assertRedirect(response, '/chats')
    await user.refresh()
    assert.equal(user.fullName, 'Ada')
  })

  test('the app is off-limits until the name is confirmed', async ({ client }) => {
    const unnamed = await User.create({ email: 'ada@example.com' })
    const blocked = await client.get('/chats').loginAs(unnamed).redirects(0)
    assertRedirect(blocked, '/start')

    const named = await User.create({ email: 'grace@example.com', fullName: 'Grace' })
    const allowed = await client.get('/chats').loginAs(named).redirects(0)
    allowed.assertStatus(200)
  })

  test('an account without a name can still log out', async ({ client }) => {
    const user = await User.create({ email: 'ada@example.com' })

    const response = await client.post('/logout').loginAs(user).withCsrfToken().redirects(0)
    assertRedirect(response, '/login')
  })
})
