import { createHash } from 'node:crypto'
import { test } from '@japa/runner'
import User from '#models/user'
import AppSignIn from '#models/app_sign_in'
import PushRegistration from '#models/push_registration'
import {
  assertRedirect,
  changePasswordRequest,
  givePassword,
  overrideConfig,
  recentlyConfirmed,
  resetDatabase,
} from '#tests/helpers'
import { completeOAuth, mockOAuthProviders } from '#tests/oauth'
import { NATIVE_ORIGIN } from '#services/client_request'
import type { ApiResponse } from '@japa/api-client'

const jarOf = (response: ApiResponse): Record<string, string> =>
  JSON.parse(response.header('x-chatter-session') ?? '{}')

const APP_UA = 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 ChatterApp/1'
const VERIFIER = 'a-verifier-that-never-leaves-the-webview-0123456789'
const challengeFor = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

/** Starts Google sign-in from the app's sign-in sheet; returns the parked token. */
async function signInSheet(client: Parameters<typeof completeOAuth>[0], assert: any) {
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

test.group('iOS app: social sign-in through the sign-in sheet', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => overrideConfig('chatter.auth.providers', ['google']))

  test('the WebView redeems the result with its verifier and is signed in', async ({
    client,
    assert,
    cleanup,
  }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    providers.google({ sub: 'g-1', name: 'Ada', email: 'ada@example.com', email_verified: true })

    const token = await signInSheet(client, assert)
    // As the bundled app sends it: from its own origin, cookies in the jar.
    const first = await client
      .get('/app-state')
      .header('origin', NATIVE_ORIGIN)
      .header('x-chatter-session', '{}')
      .accept('json')
    const jar = jarOf(first)
    const response = await client
      .post('/auth/app-handoff')
      .header('user-agent', APP_UA)
      .header('origin', NATIVE_ORIGIN)
      .header('x-chatter-session', JSON.stringify(jar))
      .header('x-xsrf-token', decodeURIComponent(jar['XSRF-TOKEN']))
      .json({ token, verifier: VERIFIER })
      .accept('json')

    response.assertStatus(200)
    assert.equal(response.header('x-chatter-next'), '/start')
    await User.findByOrFail('email', 'ada@example.com')
    // The app stays signed in past the 2-hour session.
    assert.property(jarOf(response), 'remember_web')
    // Used up.
    assert.lengthOf(await AppSignIn.all(), 0)
  })

  test('a browser that only claims to be the app gets no "stay signed in" token (L-C)', async ({
    client,
    assert,
    cleanup,
  }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    providers.google({ sub: 'g-1', name: 'Ada', email: 'ada@example.com', email_verified: true })

    const token = await signInSheet(client, assert)
    const response = await client
      .post('/auth/app-handoff')
      .header('user-agent', APP_UA)
      .json({ token, verifier: VERIFIER })
      .withCsrfToken()
      .redirects(0)

    assertRedirect(response, '/start')
    const user = await User.findByOrFail('email', 'ada@example.com')
    assert.equal(response.session('auth_web'), user.id)
    assert.equal(response.session('auth.suggested_name'), 'Ada')
    assert.notOk(response.cookie('remember_web')?.value)
  })

  test('older app builds keep "stay signed in" while the legacy setting is on', async ({
    client,
    assert,
    cleanup,
  }) => {
    cleanup(overrideConfig('chatter.ios.legacyRememberMe', true))
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    providers.google({ sub: 'g-1', name: 'Ada', email: 'ada@example.com', email_verified: true })

    const token = await signInSheet(client, assert)
    const response = await client
      .post('/auth/app-handoff')
      .header('user-agent', APP_UA)
      .json({ token, verifier: VERIFIER })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(response, '/start')
    assert.ok(response.cookie('remember_web')?.value)
  })

  test('a wrong verifier fails and uses the token up', async ({ client, assert, cleanup }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    providers.google({ sub: 'g-1', name: 'Ada', email: 'ada@example.com', email_verified: true })

    const token = await signInSheet(client, assert)
    const wrong = await client
      .post('/auth/app-handoff')
      .json({ token, verifier: 'someone-else' })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(wrong, '/login')
    assert.notExists(wrong.session('auth_web'))

    const retry = await client
      .post('/auth/app-handoff')
      .json({ token, verifier: VERIFIER })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(retry, '/login')
    assert.notExists(retry.session('auth_web'))
  })

  test('an expired result is refused', async ({ client, assert, cleanup }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    providers.google({ sub: 'g-1', name: 'Ada', email: 'ada@example.com', email_verified: true })

    const token = await signInSheet(client, assert)
    const record = await AppSignIn.firstOrFail()
    record.expiresAt = record.expiresAt.minus({ minutes: 5 })
    await record.save()

    const response = await client
      .post('/auth/app-handoff')
      .json({ token, verifier: VERIFIER })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(response, '/login')
    assert.notExists(response.session('auth_web'))
  })

  test('browsers sign in directly, with no "stay signed in" token', async ({
    client,
    assert,
    cleanup,
  }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    providers.google({ sub: 'g-1', name: 'Ada', email: 'ada@example.com', email_verified: true })

    const { response } = await completeOAuth(client, 'google')
    assertRedirect(response, '/chats')
    assert.equal(response.session('auth_web'), user.id)
    assert.notOk(response.cookie('remember_web')?.value)
  })
})

test.group('iOS app: staying signed in', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('a "stay signed in" token restores a lapsed session', async ({ client }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada', sessionVersion: 3 })
    const token = await User.rememberMeTokens.create(user, '90 days')

    const response = await client
      .get('/chats')
      .withEncryptedCookie('remember_web', token.value!.release())
      .redirects(0)
    response.assertStatus(200)
  })

  test('signing out other sessions revokes their tokens and notifications', async ({
    client,
    assert,
  }) => {
    const user = await givePassword(
      await User.create({ email: 'ada@example.com', fullName: 'Ada' }),
      'old-password'
    )
    const token = await User.rememberMeTokens.create(user, '90 days')
    await PushRegistration.create({ userId: user.id, apnsToken: 'ab'.repeat(32) })
    const { session, body } = await changePasswordRequest(user.email!, 'old-password', 'new')

    await client
      .post('/settings/security/password')
      .loginAs(user)
      .withSession(recentlyConfirmed({ 'auth.session_version': 0, ...session }))
      .json(body)
      .withCsrfToken()
      .redirects(0)

    assert.lengthOf(await User.rememberMeTokens.all(user), 0)
    assert.lengthOf(await PushRegistration.all(), 0)
    const restored = await client
      .get('/chats')
      .withEncryptedCookie('remember_web', token.value!.release())
      .redirects(0)
    assertRedirect(restored, '/login')
  })
})

test.group('iOS app: notifications', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('registers this device, and signing out unregisters it', async ({ client, assert }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const apnsToken = 'AB'.repeat(32)

    const register = await client
      .post('/push/registration')
      .loginAs(user)
      .json({ token: apnsToken })
      .withCsrfToken()
    register.assertStatus(204)
    const registration = await PushRegistration.firstOrFail()
    assert.equal(registration.apnsToken, apnsToken.toLowerCase())
    assert.equal(registration.userId, user.id)
    const cookie = register.cookie('push_registration')!

    await client
      .post('/logout')
      .loginAs(user)
      .withEncryptedCookie('push_registration', cookie.value)
      .withCsrfToken()
      .redirects(0)
    assert.lengthOf(await PushRegistration.all(), 0)
  })

  test('a token moves to whoever signs in on that phone next', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const bob = await User.create({ email: 'bob@example.com', fullName: 'Bob' })
    const apnsToken = 'cd'.repeat(32)
    await PushRegistration.create({ userId: ada.id, apnsToken })

    const response = await client
      .post('/push/registration')
      .loginAs(bob)
      .json({ token: apnsToken })
      .withCsrfToken()
    response.assertStatus(204)
    const registrations = await PushRegistration.all()
    assert.lengthOf(registrations, 1)
    assert.equal(registrations[0].userId, bob.id)
  })

  test('rejects tokens that are not hex', async ({ client }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const response = await client
      .post('/push/registration')
      .loginAs(user)
      .json({ token: '<script>' })
      .accept('json')
      .withCsrfToken()
    response.assertStatus(422)
  })
})

test.group('iOS app: apple-app-site-association', () => {
  test('lists the app for passkeys and links once configured', async ({
    client,
    assert,
    cleanup,
  }) => {
    cleanup(overrideConfig('chatter.ios.teamId', 'TEAM123456'))
    cleanup(overrideConfig('chatter.ios.bundleId', 'com.example.chatter'))

    const response = await client.get('/.well-known/apple-app-site-association')
    response.assertStatus(200)
    assert.include(response.header('content-type'), 'application/json')
    assert.deepEqual(response.body().webcredentials, { apps: ['TEAM123456.com.example.chatter'] })
    assert.deepEqual(response.body().applinks.details[0].appIDs, ['TEAM123456.com.example.chatter'])
  })

  test('is not found until the app is configured', async ({ client, cleanup }) => {
    cleanup(overrideConfig('chatter.ios.teamId', undefined))
    const response = await client.get('/.well-known/apple-app-site-association')
    response.assertStatus(404)
  })
})
