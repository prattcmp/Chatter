import { createHash } from 'node:crypto'
import { test } from '@japa/runner'
import User from '#models/user'
import AppSignIn from '#models/app_sign_in'
import AuthToken from '#models/auth_token'
import { fakeMagicLinks, overrideConfig, redeemMagicLink, resetDatabase } from '#tests/helpers'

const VERIFIER = 'desktop-verifier-that-never-leaves-the-app-0123456789'
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')

/**
 * Email sign-in links asked for from the desktop app: opened in the browser,
 * they sign the browser in and hand the same sign-in to the app.
 */
test.group('Desktop app: emailed sign-in links', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  let links: ReturnType<typeof fakeMagicLinks>
  group.each.setup(() => {
    links = fakeMagicLinks()
    return () => links.restore()
  })

  /** The app asks for a link, then the browser uses it: the token the app is handed. */
  async function openInBrowser(client: any, assert: any, handback?: string) {
    const asked = await client
      .post('/login')
      .form({
        email: 'ada@example.com',
        remember: '1',
        app_challenge: CHALLENGE,
        ...(handback ? { app_handback: handback } : {}),
      })
      .withCsrfToken()
      .redirects(0)
    asked.assertStatus(302)
    const browser = await redeemMagicLink(client, links.lastPath())
    browser.assertStatus(302)
    const location = new URL(browser.header('location')!, 'http://localhost')
    assert.equal(location.pathname, '/auth/app-callback')
    return { browser, location, token: location.searchParams.get('token')! }
  }

  test('the browser signs in and opens the app, which signs in with its verifier', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { browser, location, token } = await openInBrowser(client, assert)

    // The browser is signed in, and can carry on where it was going.
    assert.equal(browser.session('auth_web'), ada.id)
    assert.equal(location.searchParams.get('next'), '/chats')
    const page = await client.get(`${location.pathname}${location.search}`)
    assert.include(page.text(), `chatter://auth/app-callback?token=${token}`)
    assert.include(page.text(), 'class="button secondary" href="/chats">Continue in this browser')

    // The app, with the verifier it kept.
    const app = await client
      .post('/auth/app-handoff')
      .json({ token, verifier: VERIFIER })
      .withCsrfToken()
      .redirects(0)
    app.assertStatus(302)
    assert.equal(app.header('location'), '/chats')
    assert.equal(app.session('auth_web'), ada.id)
    assert.lengthOf(await AppSignIn.all(), 0)
  })

  test('someone else’s app gets nothing: the token is useless without the verifier', async ({
    client,
    assert,
  }) => {
    await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    // They asked for a link to Ada's email from their own app (their challenge);
    // Ada opened it. The token goes to Ada's machine, and they hold only a verifier.
    const { token } = await openInBrowser(client, assert)
    const theirs = await client
      .post('/auth/app-handoff')
      .json({ token, verifier: 'someone-elses-verifier-that-does-not-match-0000' })
      .withCsrfToken()
      .redirects(0)
    assert.isUndefined(theirs.session('auth_web'))
    // Used up even so.
    const again = await client
      .post('/auth/app-handoff')
      .json({ token, verifier: VERIFIER })
      .withCsrfToken()
      .redirects(0)
    assert.isUndefined(again.session('auth_web'))
  })

  test('a new account goes to the name step in both places', async ({ client, assert }) => {
    const { location, token } = await openInBrowser(client, assert)
    assert.equal(location.searchParams.get('next'), '/start')
    const app = await client
      .post('/auth/app-handoff')
      .json({ token, verifier: VERIFIER })
      .withCsrfToken()
      .redirects(0)
    assert.equal(app.header('location'), '/start')
  })

  test('the app gets the sign-in on its port, when it gave one', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { browser, location, token } = await openInBrowser(client, assert, '50123')
    assert.equal(browser.session('auth_web'), ada.id)
    assert.equal(location.searchParams.get('port'), '50123')
    assert.equal(location.searchParams.get('next'), '/chats')

    const page = await client.get(`${location.pathname}${location.search}`)
    assert.include(page.text(), `content="0;url=http://127.0.0.1:50123/handback?token=${token}"`)
    assert.include(page.text(), 'href="/chats">Continue in this browser')
    assert.notInclude(page.text(), 'chatter://')
  })

  test('a port no app would listen on is ignored', async ({ client, assert }) => {
    await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { location } = await openInBrowser(client, assert, '80')
    assert.isFalse(location.searchParams.has('port'))
  })

  test('a link pasted into the app signs in there, with nothing to hand over', async ({
    client,
    assert,
  }) => {
    await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await client
      .post('/login')
      .form({ email: 'ada@example.com', app_challenge: CHALLENGE })
      .withCsrfToken()
      .redirects(0)
    // The app's session travels in X-Chatter-Session, with its own CSRF token.
    const first = await client
      .get('/app-state')
      .header('origin', 'app://chatter')
      .header('x-chatter-session', '{}')
      .accept('json')
    const jar = JSON.parse(first.header('x-chatter-session') ?? '{}')
    const pasted = await client
      .post(links.lastPath())
      .header('origin', 'app://chatter')
      .header('x-chatter-session', JSON.stringify(jar))
      .header('x-xsrf-token', decodeURIComponent(jar['XSRF-TOKEN']))
      .accept('json')
    pasted.assertStatus(200)
    assert.equal(pasted.header('x-chatter-next'), '/chats')
    assert.lengthOf(await AppSignIn.all(), 0)
  })

  test('without a challenge (or with a malformed one) the link works as before', async ({
    client,
    assert,
  }) => {
    await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await client
      .post('/login')
      .form({ email: 'ada@example.com', app_challenge: 'not a challenge' })
      .withCsrfToken()
      .redirects(0)
    const token = await AuthToken.findByOrFail('email', 'ada@example.com')
    assert.isNull(token.appChallenge)
    const browser = await redeemMagicLink(client, links.lastPath())
    assert.equal(browser.header('location'), '/chats')
  })
})
