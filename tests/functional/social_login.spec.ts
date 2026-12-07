import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import testUtils from '@adonisjs/core/services/test_utils'
import { assertRedirect, overrideConfig } from '#tests/helpers'

/**
 * Routing around OAuth. The account-linking rules are covered by the
 * SocialAuthService unit tests; a full round trip needs real provider
 * credentials.
 */
test.group('Social login', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('unconfigured or unknown providers respond 404', async ({ client, cleanup }) => {
    cleanup(overrideConfig('chatter.auth.providers', ['google']))

    for (const provider of ['facebook', 'github']) {
      const response = await client.get(`/auth/${provider}/redirect`).redirects(0)
      response.assertStatus(404)
    }
  })

  test('a configured provider redirects to its sign-in page', async ({
    client,
    assert,
    cleanup,
  }) => {
    cleanup(overrideConfig('chatter.auth.providers', ['google']))

    const response = await client.get('/auth/google/redirect').redirects(0)

    response.assertStatus(302)
    const location = new URL(response.header('location') ?? '')
    assert.equal(location.host, 'accounts.google.com')
    assert.include(location.searchParams.get('redirect_uri')!, '/auth/google/callback')
  })

  test('canceling at the provider returns to the entry page', async ({ client, cleanup }) => {
    cleanup(overrideConfig('chatter.auth.providers', ['google']))

    const response = await client
      .get('/auth/google/callback')
      .qs({ error: 'access_denied' })
      .redirects(0)

    assertRedirect(response, '/login')
    response.assertFlashMessage('error')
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

  test('a provider error sent to /login shows that provider failed', async ({
    client,
    cleanup,
  }) => {
    cleanup(overrideConfig('chatter.auth.providers', ['google', 'microsoft']))

    const response = await errorOnLogin(client, 'microsoft', { error: 'server_error' })

    assertRedirect(response, '/login')
    response.assertFlashMessage('error', 'Microsoft sign-in failed. Please try again.')
  })

  test('canceling with the error sent to /login says it was canceled', async ({
    client,
    cleanup,
  }) => {
    cleanup(overrideConfig('chatter.auth.providers', ['microsoft']))

    const response = await errorOnLogin(client, 'microsoft', { error: 'access_denied' })

    assertRedirect(response, '/login')
    response.assertFlashMessage('error', 'Microsoft sign-in was canceled.')
  })

  test('an error on /login without a matching state is just cleared', async ({
    client,
    assert,
    cleanup,
  }) => {
    cleanup(overrideConfig('chatter.auth.providers', ['microsoft']))

    const response = await client
      .get('/login')
      .qs({ error: 'server_error', state: 'forged' })
      .redirects(0)

    assertRedirect(response, '/login')
    assert.notExists(response.flashMessages().error)
  })
})
