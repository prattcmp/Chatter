import { createHash } from 'node:crypto'
import { test } from '@japa/runner'
import User from '#models/user'
import AppSignIn from '#models/app_sign_in'
import PushRegistration from '#models/push_registration'
import { submit } from '#tests/api'
import {
  assertRedirect,
  changePasswordRequest,
  givePassword,
  overrideConfig,
  recentlyConfirmed,
  withSignIn,
} from '#tests/helpers'
import { completeOAuth, mockOAuthProviders } from '#tests/oauth'
import { NATIVE_ORIGIN } from '#services/client_request'
import type { ApiClient, ApiResponse } from '@japa/api-client'

const jarOf = (response: ApiResponse): Record<string, string> =>
  JSON.parse(response.header('x-chatter-session') ?? '{}')

const APP_UA = 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 ChatterApp/1'
const VERIFIER = 'a-verifier-that-never-leaves-the-webview-0123456789'
const challengeFor = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

/** Starts Google sign-in from the app's sign-in sheet; returns the parked token. */
async function signInSheet(client: ApiClient, assert: any) {
  const { response } = await completeOAuth(client, 'google', {
    appChallenge: challengeFor(VERIFIER),
  })
  const location = new URL(response.header('location') ?? '', 'http://localhost')
  assert.equal(location.pathname, '/auth/app-callback')
  // Only the token: the provider's code and state stay out of the app's hands.
  assert.deepEqual([...location.searchParams.keys()], ['token'])
  // The sheet's own session is never signed in.
  assert.notExists(response.session('auth_web'))
  return location.searchParams.get('token')!
}

/** The result, redeemed as the bundled app does: from its own origin, cookies in the jar. */
async function redeem(client: ApiClient, fields: { token: string; remember?: string }) {
  const first = await client
    .get('/app-state')
    .header('origin', NATIVE_ORIGIN)
    .header('x-chatter-session', '{}')
    .accept('json')
  const jar = jarOf(first)
  return client
    .post('/auth/app-handoff')
    .header('user-agent', APP_UA)
    .header('origin', NATIVE_ORIGIN)
    .header('x-chatter-session', JSON.stringify(jar))
    .header('x-xsrf-token', decodeURIComponent(jar['XSRF-TOKEN']))
    .json({ verifier: VERIFIER, ...fields })
    .accept('json')
}

test.group('iOS app: social sign-in through the sign-in sheet', (group) => {
  withSignIn(group)
  group.each.setup(() => overrideConfig('chatter.auth.providers', ['google']))
  let providers: ReturnType<typeof mockOAuthProviders>
  group.each.setup(() => {
    providers = mockOAuthProviders()
    return () => providers.restore()
  })
  const ada = { sub: 'g-1', name: 'Ada', email: 'ada@example.com', email_verified: true }

  test('from the desktop app, the browser hands back to its listener on 127.0.0.1', async ({
    client,
    assert,
  }) => {
    providers.google(ada)
    const { response } = await completeOAuth(client, 'google', {
      appChallenge: challengeFor(VERIFIER),
      handback: 50_123,
    })
    const location = new URL(response.header('location') ?? '', 'http://localhost')
    assert.equal(location.pathname, '/auth/app-callback')
    assert.equal(location.searchParams.get('port'), '50123')
    const token = location.searchParams.get('token')!
    const page = await client.get(`${location.pathname}${location.search}`)
    assert.include(page.text(), `content="0;url=http://127.0.0.1:50123/handback?token=${token}"`)

    // A port that isn't a plain unprivileged one is ignored: back to the chatter:// link.
    const odd = await client.get('/auth/app-callback').qs({ token, port: '80' })
    assert.include(odd.text(), `chatter://auth/app-callback?token=${token}`)
    assert.notInclude(odd.text(), '127.0.0.1')
  })

  test('the WebView redeems the result with its verifier and is signed in', async ({
    client,
    assert,
  }) => {
    providers.google(ada)

    const token = await signInSheet(client, assert)
    const response = await redeem(client, { token })

    response.assertStatus(200)
    assert.equal(response.header('x-chatter-next'), '/start')
    await User.findByOrFail('email', 'ada@example.com')
    // The app stays signed in past the 2-hour session.
    assert.property(jarOf(response), 'remember_web')
    // Used up.
    assert.lengthOf(await AppSignIn.all(), 0)
  })

  test('"Keep me signed in": the app stays signed in unless it was unticked', async ({
    client,
    assert,
  }) => {
    // An older build sends no choice.
    for (const [fields, stays] of [
      [{ remember: '0' }, false],
      [{ remember: '1' }, true],
      [{}, true],
    ] as const) {
      providers.google(ada)
      const token = await signInSheet(client, assert)
      const response = await redeem(client, { token, ...fields })
      response.assertStatus(200)
      assert.equal('remember_web' in jarOf(response), stays)
    }
  })

  test('browsers, even ones claiming to be the app, get no "stay signed in" token (L-C)', async ({
    client,
    assert,
    cleanup,
  }) => {
    providers.google(ada)
    providers.google({ sub: 'g-2', name: 'Bob', email: 'bob@example.com', email_verified: true })
    providers.google(ada)

    // The app's user agent, but not its origin.
    const token = await signInSheet(client, assert)
    const claimed = await submit(client, '/auth/app-handoff', {
      json: { token, verifier: VERIFIER },
    }).header('user-agent', APP_UA)
    assertRedirect(claimed, '/start')
    const user = await User.findByOrFail('email', 'ada@example.com')
    assert.equal(claimed.session('auth_web'), user.id)
    assert.equal(claimed.session('auth.suggested_name'), 'Ada')
    assert.notOk(claimed.cookie('remember_web')?.value)

    // Browsers sign in directly.
    const bob = await User.create({ email: 'bob@example.com', fullName: 'Bob' })
    const { response: direct } = await completeOAuth(client, 'google')
    assertRedirect(direct, '/chats')
    assert.equal(direct.session('auth_web'), bob.id)
    assert.notOk(direct.cookie('remember_web')?.value)

    // Older app builds keep it while the legacy setting is on.
    cleanup(overrideConfig('chatter.ios.legacyRememberMe', true))
    const legacyToken = await signInSheet(client, assert)
    const legacy = await submit(client, '/auth/app-handoff', {
      json: { token: legacyToken, verifier: VERIFIER },
    }).header('user-agent', APP_UA)
    assertRedirect(legacy, '/start')
    assert.ok(legacy.cookie('remember_web')?.value)
  })

  test('a wrong verifier fails and uses the token up; an expired result is refused', async ({
    client,
    assert,
  }) => {
    providers.google(ada)
    providers.google(ada)
    const handoff = (token: string, verifier: string) =>
      submit(client, '/auth/app-handoff', { json: { token, verifier } })

    const token = await signInSheet(client, assert)
    const wrong = await handoff(token, 'someone-else')
    assertRedirect(wrong, '/login')
    assert.notExists(wrong.session('auth_web'))
    const retry = await handoff(token, VERIFIER)
    assertRedirect(retry, '/login')
    assert.notExists(retry.session('auth_web'))

    const expiring = await signInSheet(client, assert)
    const record = await AppSignIn.firstOrFail()
    record.expiresAt = record.expiresAt.minus({ minutes: 5 })
    await record.save()
    const expired = await handoff(expiring, VERIFIER)
    assertRedirect(expired, '/login')
    assert.notExists(expired.session('auth_web'))
  })
})

test.group('iOS app: staying signed in', (group) => {
  withSignIn(group)

  test('a token restores a lapsed session; signing others out revokes tokens and pushes', async ({
    client,
    assert,
  }) => {
    const grace = await User.create({
      email: 'grace@example.com',
      fullName: 'Grace',
      sessionVersion: 3,
    })
    const graceToken = await User.rememberMeTokens.create(grace, '90 days')
    const restored = await client
      .get('/chats')
      .withEncryptedCookie('remember_web', graceToken.value!.release())
      .redirects(0)
    restored.assertStatus(200)

    const user = await givePassword(
      await User.create({ email: 'ada@example.com', fullName: 'Ada' }),
      'old-password'
    )
    const token = await User.rememberMeTokens.create(user, '90 days')
    await PushRegistration.create({ userId: user.id, apnsToken: 'ab'.repeat(32) })
    const { session, body } = await changePasswordRequest(user.email!, 'old-password', 'new')

    await submit(client, '/settings/security/password', {
      as: user,
      session: recentlyConfirmed({ 'auth.session_version': 0, ...session }),
      json: body,
    })

    assert.lengthOf(await User.rememberMeTokens.all(user), 0)
    assert.lengthOf(await PushRegistration.all(), 0)
    const revoked = await client
      .get('/chats')
      .withEncryptedCookie('remember_web', token.value!.release())
      .redirects(0)
    assertRedirect(revoked, '/login')
  })
})

test.group('iOS app: notifications', (group) => {
  withSignIn(group)

  test('registers this device, moves it to whoever signs in next; signing out unregisters', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const bob = await User.create({ email: 'bob@example.com', fullName: 'Bob' })
    const register = (user: User, token: string) =>
      client.post('/push/registration').loginAs(user).json({ token }).withCsrfToken()

    const notHex = await register(ada, '<script>').accept('json')
    notHex.assertStatus(422)

    const apnsToken = 'AB'.repeat(32)
    const registered = await register(ada, apnsToken)
    registered.assertStatus(204)
    const registration = await PushRegistration.firstOrFail()
    assert.equal(registration.apnsToken, apnsToken.toLowerCase())
    assert.equal(registration.userId, ada.id)

    const moved = await register(bob, apnsToken)
    moved.assertStatus(204)
    const registrations = await PushRegistration.all()
    assert.lengthOf(registrations, 1)
    assert.equal(registrations[0].userId, bob.id)

    await submit(client, '/logout', { as: bob }).withEncryptedCookie(
      'push_registration',
      moved.cookie('push_registration')!.value
    )
    assert.lengthOf(await PushRegistration.all(), 0)
  })
})

test.group('iOS app: apple-app-site-association', () => {
  test('is not found until the app is configured, then lists it for passkeys and links', async ({
    client,
    assert,
    cleanup,
  }) => {
    const unset = overrideConfig('chatter.ios.teamId', undefined)
    try {
      const missing = await client.get('/.well-known/apple-app-site-association')
      missing.assertStatus(404)
    } finally {
      unset()
    }

    cleanup(overrideConfig('chatter.ios.teamId', 'TEAM123456'))
    cleanup(overrideConfig('chatter.ios.bundleId', 'com.example.chatter'))
    const response = await client.get('/.well-known/apple-app-site-association')
    response.assertStatus(200)
    assert.include(response.header('content-type'), 'application/json')
    assert.deepEqual(response.body().webcredentials, { apps: ['TEAM123456.com.example.chatter'] })
    assert.deepEqual(response.body().applinks.details[0].appIDs, ['TEAM123456.com.example.chatter'])
  })
})
