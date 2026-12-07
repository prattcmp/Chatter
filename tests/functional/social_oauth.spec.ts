import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import SocialAccount from '#models/social_account'
import MagicLinkService from '#services/magic_link_service'
import {
  assertRedirect,
  enableTwoFactor,
  fakeMagicLinks,
  overrideConfig,
  redeemMagicLink,
} from '#tests/helpers'
import { completeOAuth, mockOAuthProviders } from '#tests/oauth'

/**
 * Full OAuth round trips through the real Google, Microsoft and Facebook
 * drivers, with the providers' token and profile endpoints mocked.
 */
test.group('Social sign-in (mocked providers)', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() =>
    overrideConfig('chatter.auth.providers', ['google', 'microsoft', 'facebook'])
  )

  test('Google: a new user is created and sent to confirm the name', async ({
    client,
    assert,
    cleanup,
  }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    providers.google({
      sub: 'g-1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      email_verified: true,
    })

    const { authorizeUrl, response } = await completeOAuth(client, 'google')

    assert.equal(authorizeUrl.host, 'accounts.google.com')
    assertRedirect(response, '/start')
    assert.exists(response.session('auth_web'))
    assert.equal(response.session('auth.suggested_name'), 'Ada Lovelace')
    providers.assertAllCalled()

    const user = await User.findByOrFail('email', 'ada@example.com')
    assert.isNull(user.fullName)
    assert.isNotNull(user.emailVerifiedAt)
    const account = await SocialAccount.findByOrFail('userId', user.id)
    assert.equal(account.providerUserId, 'g-1')
  })

  test('Microsoft: the custom driver signs in an existing linked user', async ({
    client,
    assert,
    cleanup,
  }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    providers.microsoft({ id: 'ms-1', displayName: 'Ada', mail: 'ada@example.com' })
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await SocialAccount.create({ userId: user.id, provider: 'microsoft', providerUserId: 'ms-1' })

    const { authorizeUrl, response } = await completeOAuth(client, 'microsoft')

    assert.equal(authorizeUrl.host, 'login.microsoftonline.com')
    assertRedirect(response, '/chats')
    assert.equal(response.session('auth_web'), user.id)
    providers.assertAllCalled()
  })

  test('Microsoft: a personal account signs in directly with its verified email', async ({
    client,
    assert,
    cleanup,
  }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    const links = fakeMagicLinks()
    cleanup(links.restore)
    providers.microsoft(
      { id: 'ms-1', displayName: 'Ada', mail: 'ignored@example.com' },
      { idToken: { tid: '9188040d-6c67-4c5b-b112-36a304b66dad', email: 'Ada@Example.com' } }
    )
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    const { response } = await completeOAuth(client, 'microsoft')

    // The ID token's email (not Graph's) links the existing account, no link sent.
    assertRedirect(response, '/chats')
    assert.equal(response.session('auth_web'), user.id)
    assert.lengthOf(links.sent(), 0)
    const account = await SocialAccount.findByOrFail('provider', 'microsoft')
    assert.equal(account.userId, user.id)
    providers.assertAllCalled()
  })

  test('Microsoft: a work account with a domain-verified email signs in directly', async ({
    client,
    assert,
    cleanup,
  }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    providers.microsoft(
      { id: 'ms-2', displayName: 'Ada Lovelace', mail: 'ada@contoso.com' },
      { idToken: { tid: 'contoso-tenant', email: 'ada@contoso.com', xms_edov: true } }
    )

    const { response } = await completeOAuth(client, 'microsoft')

    assertRedirect(response, '/start')
    const user = await User.findByOrFail('email', 'ada@contoso.com')
    assert.equal(response.session('auth_web'), user.id)
    assert.isNotNull(user.emailVerifiedAt)
  })

  test('Microsoft: a work account without xms_edov must confirm the email', async ({
    client,
    assert,
    cleanup,
  }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    const links = fakeMagicLinks()
    cleanup(links.restore)
    providers.microsoft(
      { id: 'ms-3', displayName: 'Mallory', mail: 'ada@example.com' },
      { idToken: { tid: 'evil-tenant', email: 'ada@example.com' } }
    )
    await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    const { response } = await completeOAuth(client, 'microsoft')

    assertRedirect(response, '/auth/check-email')
    assert.notExists(response.session('auth_web'))
    assert.lengthOf(await SocialAccount.all(), 0)
    assert.lengthOf(links.sent(), 1)
  })

  test('Facebook: an unverified email must be confirmed before linking an account', async ({
    client,
    assert,
    cleanup,
  }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    const links = fakeMagicLinks()
    cleanup(links.restore)
    providers.facebook({ id: 'fb-1', name: 'Mallory', email: 'ada@example.com' })
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    const { response } = await completeOAuth(client, 'facebook')

    // Nothing is linked or signed in: the email's owner gets a link instead.
    assertRedirect(response, '/auth/check-email')
    assert.notExists(response.session('auth_web'))
    assert.lengthOf(await SocialAccount.all(), 0)
    assert.equal(links.sent()[0].purpose, 'login')

    // Only when the owner uses the link is Facebook linked to their account.
    const redeemed = await redeemMagicLink(client, links.lastPath())
    assertRedirect(redeemed, '/chats')
    const account = await SocialAccount.findByOrFail('provider', 'facebook')
    assert.equal(account.userId, user.id)
    assert.equal(account.providerUserId, 'fb-1')
  })

  test('Facebook: a new email gets a signup link, and the account is made on confirm', async ({
    client,
    assert,
    cleanup,
  }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    const links = fakeMagicLinks()
    cleanup(links.restore)
    providers.facebook({ id: 'fb-2', name: 'Grace Hopper', email: 'grace@example.com' })

    const { response } = await completeOAuth(client, 'facebook')

    assertRedirect(response, '/auth/check-email')
    assert.lengthOf(await User.all(), 0)
    assert.equal(links.sent()[0].purpose, 'signup')

    const redeemed = await redeemMagicLink(client, links.lastPath())
    assertRedirect(redeemed, '/start')
    // The provider's name prefills the name step.
    assert.equal(redeemed.session('auth.suggested_name'), 'Grace Hopper')
    const user = await User.findByOrFail('email', 'grace@example.com')
    assert.isNotNull(user.emailVerifiedAt)
    const account = await SocialAccount.findByOrFail('userId', user.id)
    assert.equal(account.provider, 'facebook')
  })

  test('Facebook: within the email cooldown, no link is sent and the user is told why', async ({
    client,
    assert,
    cleanup,
  }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    const links = fakeMagicLinks()
    cleanup(links.restore)
    providers.facebook({ id: 'fb-5', name: 'Grace Hopper', email: 'grace@example.com' })

    // A link was just sent to this address (e.g. from the email form).
    await MagicLinkService.sendFor('grace@example.com')
    const { response } = await completeOAuth(client, 'facebook')

    assertRedirect(response, '/login')
    assert.match(
      String(response.flashMessages().error),
      /We just emailed grace@example\.com a link/
    )
    assert.lengthOf(links.sent(), 1)
  })

  test('the response is the same whether or not an account exists', async ({ client, cleanup }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    const links = fakeMagicLinks()
    cleanup(links.restore)
    providers.facebook({ id: 'fb-3', name: 'A', email: 'existing@example.com' })
    providers.facebook({ id: 'fb-4', name: 'B', email: 'new@example.com' })
    await User.create({ email: 'existing@example.com', fullName: 'A' })

    const existing = await completeOAuth(client, 'facebook')
    const fresh = await completeOAuth(client, 'facebook')

    assertRedirect(existing.response, '/auth/check-email')
    assertRedirect(fresh.response, '/auth/check-email')
  })

  test('with 2FA on, a social sign-in stops at the code step', async ({
    client,
    assert,
    cleanup,
  }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    providers.google({ sub: 'g-2', name: 'Ada', email: 'ada@example.com', email_verified: true })
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await enableTwoFactor(user)

    const { response } = await completeOAuth(client, 'google')

    assertRedirect(response, '/login/verify')
    assert.notExists(response.session('auth_web'))
  })

  test('the default account can never sign in with a provider', async ({
    client,
    assert,
    cleanup,
  }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    providers.google({
      sub: 'g-3',
      name: 'Default',
      email: 'default@chatter.local',
      email_verified: true,
    })

    const { response } = await completeOAuth(client, 'google')

    assertRedirect(response, '/login')
    assert.notExists(response.session('auth_web'))
  })
})

/**
 * The callback's query string is the provider's `code` and `state`; redirects
 * forward the query by default (config/app.ts), so make sure none do here.
 */
test.group('Social sign-in: the provider query string stays behind', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => overrideConfig('chatter.auth.providers', ['google']))

  test('after signing in', async ({ client, assert, cleanup }) => {
    const providers = mockOAuthProviders()
    cleanup(providers.restore)
    await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    providers.google({ sub: 'g-1', name: 'Ada', email: 'ada@example.com', email_verified: true })

    const { response } = await completeOAuth(client, 'google')
    assert.equal(response.header('location'), '/chats')
  })

  test('after a failed sign-in', async ({ client, assert }) => {
    // No state cookie: the sign-in "expired".
    const response = await client
      .get('/auth/google/callback')
      .qs({ code: 'mock-authorization-code', state: 'stale' })
      .redirects(0)
    assert.equal(response.header('location'), '/login')
    assert.exists(response.flashMessages().error)
  })
})
