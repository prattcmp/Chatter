import { test } from '@japa/runner'
import type { ApiResponse } from '@japa/api-client'
import User from '#models/user'
import {
  assertNext,
  assertRedirect,
  fakeMagicLinks,
  overrideConfig,
  resetDatabase,
} from '#tests/helpers'

/**
 * How the single-page app talks to the server: pages and forms keep their
 * URLs, a browser opening one gets the app, and the app's own fetches get
 * JSON (JsonNavigationMiddleware, SpaMiddleware, SessionHeaderMiddleware).
 */
test.group('App client / JSON navigation', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('a redirect becomes the next page for the app', async ({ client, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    const response = await client
      .post('/login')
      .json({ email: 'ada@example.com' })
      .accept('json')
      .withCsrfToken()
    assertNext(response, '/auth/check-email')
    response.assertBody({})
  })

  test('a plain form post still gets a redirect', async ({ client, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    const response = await client
      .post('/login')
      .form({ email: 'ada@example.com' })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(response, '/auth/check-email')
  })

  test('flashed field errors come back as 422', async ({ client, assert }) => {
    const response = await client
      .post('/login/phone')
      .json({ phone: '12' })
      .accept('json')
      .withCsrfToken()
    response.assertStatus(422)
    assert.equal(response.header('location'), undefined)
    assert.deepEqual(
      response.body().errors.map((error: { field: string }) => error.field),
      ['phone']
    )
  })

  test('a toast and "back" use the page the app is on', async ({ client, assert }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const response = await client
      .post('/settings/security/two-factor/disable')
      .loginAs(user)
      .json({ code: '000000' })
      .header('x-chatter-page', '/settings/security')
      .accept('json')
      .withCsrfToken()
    // Not recently confirmed: sent to confirm, and back here afterward.
    assertNext(response, '/settings/security/confirm')
    assert.equal(response.session().auth?.intended, '/settings/security')
  })

  test('a signed-out fetch gets 401, not the login page', async ({ client }) => {
    const response = await client.get('/settings/security').accept('json')
    response.assertStatus(401)
  })
})

test.group('App client / app state', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('says who is signed in and how the server is set up', async ({ client, assert }) => {
    const signedOut = await client.get('/app-state').accept('json')
    signedOut.assertBodyContains({ authEnabled: true, user: null })
    assert.properties(signedOut.body(), ['smsEnabled', 'legal'])

    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada Lovelace' })
    const signedIn = await client.get('/app-state').loginAs(user).accept('json')
    signedIn.assertBodyContains({ user: { id: user.id, fullName: 'Ada Lovelace' } })
  })
})

test.group('App client / pages', () => {
  test('a browser opening an app page gets the app', async ({ client, assert }) => {
    for (const path of ['/chats', '/settings/security', '/auth/magic/abc', '/no-such-page']) {
      const response = await client.get(path).header('accept', 'text/html').redirects(0)
      response.assertStatus(200)
      assert.include(response.text(), '<div id="app"', path)
      assert.include(response.header('content-security-policy'), "script-src 'self'")
      assert.equal(response.header('cache-control'), 'no-cache')
    }
  })

  test('server pages are left to the server', async ({ client, assert }) => {
    const health = await client.get('/health').header('accept', 'text/html')
    assert.notInclude(health.text(), '<div id="app"')

    const oauth = await client
      .get('/auth/google/redirect')
      .header('accept', 'text/html')
      .redirects(0)
    assert.notInclude(oauth.text(), '<div id="app"')
  })
})

/**
 * The iOS app's cookies, kept as a JSON jar in the Keychain and sent in a
 * header (its bundled origin can't hold cookies for this server).
 */
test.group('App client / session header', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  function jarOf(response: ApiResponse): Record<string, string> {
    return JSON.parse(response.header('x-chatter-session') ?? '{}')
  }

  test('carries the session and CSRF token without cookies', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    const first = await client.get('/app-state').header('x-chatter-session', '{}').accept('json')
    assert.equal(first.header('set-cookie'), undefined)
    const jar = jarOf(first)
    assert.property(jar, 'XSRF-TOKEN')

    const entered = await client
      .post('/login')
      .header('x-chatter-session', JSON.stringify(jar))
      .header('x-xsrf-token', decodeURIComponent(jar['XSRF-TOKEN']))
      .json({ email: 'ada@example.com' })
      .accept('json')
    assertNext(entered, '/auth/check-email')
    assert.equal(entered.header('set-cookie'), undefined)
    const after = jarOf(entered)
    assert.property(after, 'adonis-session')

    // The next step reads the email kept in that session.
    const page = await client
      .get('/auth/check-email')
      .header('x-chatter-session', JSON.stringify(after))
      .accept('json')
    page.assertStatus(200)
    page.assertBodyContains({ email: 'ada@example.com' })
  })

  test('without the CSRF token, a post is refused', async ({ client, assert }) => {
    const first = await client.get('/app-state').header('x-chatter-session', '{}').accept('json')
    const response = await client
      .post('/login')
      .header('x-chatter-session', JSON.stringify(jarOf(first)))
      .json({ email: 'ada@example.com' })
      .accept('json')
    response.assertStatus(403)
    assert.isString(response.body().flash.error)
  })

  test('ignores a malformed jar', async ({ client }) => {
    const response = await client
      .get('/app-state')
      .header('x-chatter-session', 'not json')
      .accept('json')
    response.assertStatus(200)
    response.assertBodyContains({ user: null })
  })
})

/**
 * The iOS app's bundled frontend calls from capacitor://localhost, so it
 * needs CORS, including on the anonymous gateway, which answers before the
 * CORS middleware runs.
 */
test.group('App client / iOS origin', () => {
  const origin = 'capacitor://localhost'

  test('may call the app routes and read the app headers', async ({ client, assert }) => {
    const preflight = await client
      .options('/login')
      .header('origin', origin)
      .header('access-control-request-method', 'POST')
      .header('access-control-request-headers', 'x-chatter-session, x-xsrf-token')
    assert.equal(preflight.header('access-control-allow-origin'), origin)

    const response = await client.get('/app-state').header('origin', origin).accept('json')
    assert.equal(response.header('access-control-allow-origin'), origin)
    assert.include(response.header('access-control-expose-headers'), 'x-chatter-session')
  })

  test('may call the anonymous gateway, without credentials', async ({ client, assert }) => {
    const preflight = await client
      .options('/m/vault/create')
      .header('origin', origin)
      .header('access-control-request-method', 'POST')
      .header('access-control-request-headers', 'content-type')
    preflight.assertStatus(204)
    assert.equal(preflight.header('access-control-allow-origin'), origin)
    assert.notExists(preflight.header('access-control-allow-credentials'))
  })

  test('other sites may not', async ({ client, assert }) => {
    const response = await client
      .get('/app-state')
      .header('origin', 'https://evil.example')
      .accept('json')
    assert.notExists(response.header('access-control-allow-origin'))

    const gateway = await client.options('/m/vault/create').header('origin', 'https://evil.example')
    assert.notExists(gateway.header('access-control-allow-origin'))
  })
})
