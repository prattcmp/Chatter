import { test } from '@japa/runner'
import User from '#models/user'
import DefaultUserService from '#services/default_user_service'
import { assertRedirect, overrideConfig, resetDatabase } from '#tests/helpers'

/**
 * AUTH_ENABLED=false: the app runs as a single default user that is only
 * asked for a name on first run.
 */
test.group('Auth disabled', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', false))

  test('first visit is sent to the name page', async ({ client }) => {
    const response = await client.get('/chats').redirects(0)
    assertRedirect(response, '/start')

    const page = await client.get('/start').accept('json')
    page.assertBodyContains({ fullName: '' })
  })

  test('submitting a name creates the default user and logs in', async ({ client, assert }) => {
    const response = await client
      .post('/start')
      .form({ fullName: 'Ada Lovelace' })
      .withCsrfToken()
      .redirects(0)

    assertRedirect(response, '/chats')
    const user = await DefaultUserService.find()
    assert.equal(user?.fullName, 'Ada Lovelace')
    assert.isFalse(user!.hasPassword)
    assert.exists(response.session('auth_web'))
  })

  test('a blank name is rejected', async ({ client, assert }) => {
    await client.post('/start').form({ fullName: '  ' }).withCsrfToken().redirects(0)
    assert.lengthOf(await User.all(), 0)
  })

  test('later sessions skip the name page', async ({ client }) => {
    await DefaultUserService.create('Ada')

    const entry = await client.get('/start').redirects(0)
    assertRedirect(entry, '/chats')

    // Protected pages log the default user in automatically.
    const chats = await client.get('/chats').accept('json')
    chats.assertStatus(200)
    chats.assertBodyContains({ chatEnabled: false })
  })

  test('the app is told auth is off so it can hide auth UI', async ({ client }) => {
    await DefaultUserService.create('Ada')

    const response = await client.get('/app-state').accept('json')
    response.assertBodyContains({ authEnabled: false })
  })

  test('logout responds 404', async ({ client }) => {
    const user = await DefaultUserService.create('Ada')

    const response = await client.post('/logout').loginAs(user).withCsrfToken().redirects(0)
    response.assertStatus(404)
  })

  test('auth-only routes respond 404', async ({ client }) => {
    for (const url of ['/login', '/auth/check-email', '/auth/magic/abc', '/auth/google/redirect']) {
      const response = await client.get(url).redirects(0)
      response.assertStatus(404)
    }
  })

  test('two-factor and account pages respond 404', async ({ client }) => {
    const user = await DefaultUserService.create('Ada')
    for (const url of ['/login/verify', '/settings/security', '/account/setup']) {
      const response = await client.get(url).loginAs(user).redirects(0)
      response.assertStatus(404)
    }
  })
})
