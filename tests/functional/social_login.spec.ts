import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { assertRedirect, overrideConfig, resetDatabase } from '#tests/helpers'

/**
 * Routing around OAuth. Full round trips with mocked providers are in
 * social_oauth.spec.ts; the account-linking rules in the SocialAuthService
 * unit tests.
 */
test.group('Social login', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('a configured provider redirects to its sign-in page; others respond 404', async ({
    client,
    assert,
    cleanup,
  }) => {
    cleanup(overrideConfig('chatter.auth.providers', ['google']))

    for (const provider of ['facebook', 'github']) {
      const response = await client.get(`/auth/${provider}/redirect`).redirects(0)
      response.assertStatus(404)
    }

    const response = await client.get('/auth/google/redirect').redirects(0)
    response.assertStatus(302)
    const location = new URL(response.header('location') ?? '')
    assert.equal(location.host, 'accounts.google.com')
    assert.include(location.searchParams.get('redirect_uri')!, '/auth/google/callback')
  })

  /**
   * Starts the provider's redirect, then lands on /login with `qs` plus the
   * state it sent (as Microsoft does when it reports an error there).
   */
  async function errorOnLogin(client: ApiClient, provider: string, qs: Record<string, string>) {
    const redirect = await client.get(`/auth/${provider}/redirect`).redirects(0)
    const state = new URL(redirect.header('location') ?? '').searchParams.get('state') ?? ''
    let request = client
      .get('/login')
      .qs({ state, ...qs })
      .redirects(0)
    for (const cookie of Object.values(redirect.cookies())) {
      request = request.withEncryptedCookie(cookie.name, cookie.value)
    }
    return request
  }

  test('canceled or failed sign-ins return to /login and say why', async ({
    client,
    assert,
    cleanup,
  }) => {
    cleanup(overrideConfig('chatter.auth.providers', ['google', 'microsoft']))

    const canceled = await client
      .get('/auth/google/callback')
      .qs({ error: 'access_denied' })
      .redirects(0)
    assertRedirect(canceled, '/login')
    canceled.assertFlashMessage('error')

    // No state cookie: the sign-in "expired". Redirects forward the query by
    // default (config/app.ts), so the provider's code and state must stay behind.
    const stale = await client
      .get('/auth/google/callback')
      .qs({ code: 'mock-authorization-code', state: 'stale' })
      .redirects(0)
    assert.equal(stale.header('location'), '/login')
    assert.exists(stale.flashMessages().error)

    // Microsoft reports some errors on /login, with the state it was sent.
    const failed = await errorOnLogin(client, 'microsoft', { error: 'server_error' })
    assertRedirect(failed, '/login')
    failed.assertFlashMessage('error', 'Microsoft sign-in failed. Please try again.')

    const declined = await errorOnLogin(client, 'microsoft', { error: 'access_denied' })
    assertRedirect(declined, '/login')
    declined.assertFlashMessage('error', 'Microsoft sign-in was canceled.')

    // Without a matching state, the error is just cleared.
    const forged = await client
      .get('/login')
      .qs({ error: 'server_error', state: 'forged' })
      .redirects(0)
    assertRedirect(forged, '/login')
    assert.notExists(forged.flashMessages().error)
  })
})
