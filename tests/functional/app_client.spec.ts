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

  test('redirects become the next page for the app; plain forms still redirect; errors are 422', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    const fetched = await client
      .post('/login')
      .json({ email: 'ada@example.com' })
      .accept('json')
      .withCsrfToken()
    assertNext(fetched, '/auth/check-email')
    fetched.assertBody({})

    const posted = await client
      .post('/login')
      .form({ email: 'grace@example.com' })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(posted, '/auth/check-email')

    // Flashed field errors come back as 422.
    const invalid = await client
      .post('/login/phone')
      .json({ phone: '12' })
      .accept('json')
      .withCsrfToken()
    invalid.assertStatus(422)
    assert.equal(invalid.header('location'), undefined)
    assert.deepEqual(
      invalid.body().errors.map((error: { field: string }) => error.field),
      ['phone']
    )
  })

  test('a signed-out fetch gets 401; a toast and "back" use the page the app is on', async ({
    client,
    assert,
  }) => {
    const signedOut = await client.get('/settings/security').accept('json')
    signedOut.assertStatus(401)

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

  test('app state says who is signed in and how the server is set up', async ({
    client,
    assert,
  }) => {
    const signedOut = await client.get('/app-state').accept('json')
    signedOut.assertBodyContains({ authEnabled: true, user: null })
    assert.properties(signedOut.body(), ['smsEnabled', 'legal'])

    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada Lovelace' })
    const signedIn = await client.get('/app-state').loginAs(user).accept('json')
    signedIn.assertBodyContains({ user: { id: user.id, fullName: 'Ada Lovelace' } })
  })
})

test.group('App client / pages', () => {
  test('a browser opening an app page gets the app; server pages are left alone', async ({
    client,
    assert,
  }) => {
    for (const path of ['/chats', '/settings/security', '/auth/magic/abc', '/no-such-page']) {
      const response = await client.get(path).header('accept', 'text/html').redirects(0)
      response.assertStatus(200)
      assert.include(response.text(), '<div id="app"', path)
      assert.include(response.header('content-security-policy'), "script-src 'self'")
      assert.equal(response.header('cache-control'), 'no-cache')
    }

    // The health check responds without signing in.
    const health = await client.get('/health')
    health.assertStatus(200)
    health.assertBody({ status: 'ok' })
    const healthPage = await client.get('/health').header('accept', 'text/html')
    assert.notInclude(healthPage.text(), '<div id="app"')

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

  test('carries the session and CSRF token without cookies, and needs the token', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    // A malformed jar is ignored.
    const malformed = await client
      .get('/app-state')
      .header('x-chatter-session', 'not json')
      .accept('json')
    malformed.assertStatus(200)
    malformed.assertBodyContains({ user: null })

    // Without the CSRF token, a post is refused.
    const stranger = await client.get('/app-state').header('x-chatter-session', '{}').accept('json')
    const forged = await client
      .post('/login')
      .header('x-chatter-session', JSON.stringify(jarOf(stranger)))
      .json({ email: 'ada@example.com' })
      .accept('json')
    forged.assertStatus(403)
    assert.isString(forged.body().flash.error)

    const first = await client.get('/app-state').header('x-chatter-session', '{}').accept('json')
    assert.equal(first.header('set-cookie'), undefined)
    const jar = jarOf(first)
    // Older app builds still find the token in the jar (it never reaches a browser).
    assert.property(jar, 'XSRF-TOKEN')

    const entered = await client
      .post('/login')
      .header('x-chatter-session', JSON.stringify(jar))
      .header('x-csrf-token', first.header('x-chatter-csrf'))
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

  test('older app builds can still send the token from the jar', async ({ client, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    const first = await client.get('/app-state').header('x-chatter-session', '{}').accept('json')
    const jar = jarOf(first)
    const entered = await client
      .post('/login')
      .header('x-chatter-session', JSON.stringify(jar))
      .header('x-xsrf-token', decodeURIComponent(jar['XSRF-TOKEN']))
      .json({ email: 'ada@example.com' })
      .accept('json')
    assertNext(entered, '/auth/check-email')
  })
})

/**
 * The website's CSRF token comes in a response header, never in a cookie
 * that scripts on the page can read (CsrfHeaderMiddleware).
 */
test.group('App client / CSRF token', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  /** What a browser sets from a response, as a Cookie header for the next request. */
  function cookiesFrom(response: ApiResponse) {
    return setCookies(response)
      .map((line) => line.split(';')[0])
      .join('; ')
  }

  function setCookies(response: ApiResponse): string[] {
    const header = response.header('set-cookie')
    return header === undefined ? [] : Array.isArray(header) ? header : [header]
  }

  test('comes in a header, and every cookie is HttpOnly', async ({ client, assert, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    const first = await client.get('/app-state').accept('json')
    first.assertStatus(200)
    const token = first.header('x-chatter-csrf')
    assert.isString(token)
    const cookies = setCookies(first)
    assert.isNotEmpty(cookies)
    for (const line of cookies) {
      assert.notMatch(line, /^XSRF-TOKEN=/)
      assert.match(line, /;\s*HttpOnly/i, line)
      assert.match(line, /;\s*SameSite=Lax/i, line)
    }

    const entered = await client
      .post('/login')
      .header('cookie', cookiesFrom(first))
      .header('x-csrf-token', token)
      .json({ email: 'ada@example.com' })
      .accept('json')
    assertNext(entered, '/auth/check-email')
    assert.isString(entered.header('x-chatter-csrf'))
  })

  test('a refusal says why and carries a fresh token to retry with', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    const refused = await client.post('/login').json({ email: 'ada@example.com' }).accept('json')
    refused.assertStatus(403)
    assert.equal(refused.body().code, 'E_BAD_CSRF_TOKEN')
    const token = refused.header('x-chatter-csrf')
    assert.isString(token)

    const retried = await client
      .post('/login')
      .header('cookie', cookiesFrom(refused))
      .header('x-csrf-token', token)
      .json({ email: 'ada@example.com' })
      .accept('json')
    assertNext(retried, '/auth/check-email')
  })

  test("clears a browser's leftover XSRF-TOKEN cookie", async ({ client, assert }) => {
    const response = await client
      .get('/app-state')
      .header('cookie', 'XSRF-TOKEN=left-over')
      .accept('json')
    const cleared = setCookies(response).find((line) => line.startsWith('XSRF-TOKEN='))
    assert.isDefined(cleared)
    assert.match(cleared ?? '', /^XSRF-TOKEN=;/)
    assert.match(cleared ?? '', /Max-Age=-1|Expires=Thu, 01 Jan 1970/i)
  })
})

/**
 * The iOS app's bundled frontend calls from capacitor://localhost, so it
 * needs CORS, including on the anonymous gateway, which answers before the
 * CORS middleware runs.
 */
test.group('App client / iOS origin', () => {
  test('only the iOS origin may call the app routes and the gateway (without credentials)', async ({
    client,
    assert,
  }) => {
    const origin = 'capacitor://localhost'
    const preflight = await client
      .options('/login')
      .header('origin', origin)
      .header('access-control-request-method', 'POST')
      .header('access-control-request-headers', 'x-chatter-session, x-csrf-token')
    assert.equal(preflight.header('access-control-allow-origin'), origin)

    const response = await client.get('/app-state').header('origin', origin).accept('json')
    assert.equal(response.header('access-control-allow-origin'), origin)
    assert.include(response.header('access-control-expose-headers'), 'x-chatter-session')
    assert.include(response.header('access-control-expose-headers'), 'x-chatter-csrf')

    const gatewayPreflight = await client
      .options('/m/vault/create')
      .header('origin', origin)
      .header('access-control-request-method', 'POST')
      .header('access-control-request-headers', 'content-type')
    gatewayPreflight.assertStatus(204)
    assert.equal(gatewayPreflight.header('access-control-allow-origin'), origin)
    assert.notExists(gatewayPreflight.header('access-control-allow-credentials'))

    // Other sites may not.
    const evil = await client
      .get('/app-state')
      .header('origin', 'https://evil.example')
      .accept('json')
    assert.notExists(evil.header('access-control-allow-origin'))
    const gateway = await client.options('/m/vault/create').header('origin', 'https://evil.example')
    assert.notExists(gateway.header('access-control-allow-origin'))
  })
})
