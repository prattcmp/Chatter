import { test } from '@japa/runner'
import User from '#models/user'
import SocialAccount from '#models/social_account'
import MagicLinkService from '#services/magic_link_service'
import {
  assertRedirect,
  enableTwoFactor,
  fakeMagicLinks,
  overrideConfig,
  redeemMagicLink,
  resetDatabase,
} from '#tests/helpers'
import { completeOAuth, mockOAuthProviders } from '#tests/oauth'

/**
 * Full OAuth round trips through the real Google, Microsoft and Facebook
 * drivers, with the providers' token and profile endpoints mocked. Each mock
 * answers once, in the order they were set up.
 */
test.group('Social sign-in (mocked providers)', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() =>
    overrideConfig('chatter.auth.providers', ['google', 'microsoft', 'facebook'])
  )
  let providers: ReturnType<typeof mockOAuthProviders>
  group.each.setup(() => {
    providers = mockOAuthProviders()
    return () => providers.restore()
  })
  let links: ReturnType<typeof fakeMagicLinks>
  group.each.setup(() => {
    links = fakeMagicLinks()
    return () => links.restore()
  })

  test('Google: a new user is made, 2FA stops at the code step, the default is refused', async ({
    client,
    assert,
  }) => {
    providers.google({
      sub: 'g-1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      email_verified: true,
    })
    providers.google({ sub: 'g-2', name: 'Bob', email: 'bob@example.com', email_verified: true })
    providers.google({
      sub: 'g-3',
      name: 'Default',
      email: 'default@chatter.local',
      email_verified: true,
    })
    const bob = await User.create({ email: 'bob@example.com', fullName: 'Bob' })
    await enableTwoFactor(bob)

    const { authorizeUrl, response } = await completeOAuth(client, 'google')
    assert.equal(authorizeUrl.host, 'accounts.google.com')
    // Exactly: redirects forward the query by default (config/app.ts), and the
    // provider's code and state must stay behind.
    assert.equal(response.header('location'), '/start')
    assert.exists(response.session('auth_web'))
    assert.equal(response.session('auth.suggested_name'), 'Ada Lovelace')
    const ada = await User.findByOrFail('email', 'ada@example.com')
    assert.isNull(ada.fullName)
    assert.isNotNull(ada.emailVerifiedAt)
    const account = await SocialAccount.findByOrFail('userId', ada.id)
    assert.equal(account.providerUserId, 'g-1')

    const twoFactor = await completeOAuth(client, 'google')
    assertRedirect(twoFactor.response, '/login/verify')
    assert.notExists(twoFactor.response.session('auth_web'))

    const defaultAccount = await completeOAuth(client, 'google')
    assertRedirect(defaultAccount.response, '/login')
    assert.notExists(defaultAccount.response.session('auth_web'))
    providers.assertAllCalled()
  })

  test('Microsoft: a linked user, or a personal account by its ID token email, signs in', async ({
    client,
    assert,
  }) => {
    providers.microsoft({ id: 'ms-1', displayName: 'Ada', mail: 'ada@example.com' })
    providers.microsoft(
      { id: 'ms-4', displayName: 'Bob', mail: 'ignored@example.com' },
      { idToken: { tid: '9188040d-6c67-4c5b-b112-36a304b66dad', email: 'Bob@Example.com' } }
    )
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await SocialAccount.create({ userId: ada.id, provider: 'microsoft', providerUserId: 'ms-1' })
    const bob = await User.create({ email: 'bob@example.com', fullName: 'Bob' })

    const linked = await completeOAuth(client, 'microsoft')
    assert.equal(linked.authorizeUrl.host, 'login.microsoftonline.com')
    assert.equal(linked.response.header('location'), '/chats')
    assert.equal(linked.response.session('auth_web'), ada.id)

    // The ID token's email (not Graph's) links the existing account, no link sent.
    const personal = await completeOAuth(client, 'microsoft')
    assertRedirect(personal.response, '/chats')
    assert.equal(personal.response.session('auth_web'), bob.id)
    assert.lengthOf(links.sent(), 0)
    const account = await SocialAccount.findByOrFail('providerUserId', 'ms-4')
    assert.equal(account.userId, bob.id)
    providers.assertAllCalled()
  })

  test('Microsoft: a work account signs in directly only with xms_edov', async ({
    client,
    assert,
  }) => {
    providers.microsoft(
      { id: 'ms-2', displayName: 'Ada Lovelace', mail: 'ada@contoso.com' },
      { idToken: { tid: 'contoso-tenant', email: 'ada@contoso.com', xms_edov: true } }
    )
    providers.microsoft(
      { id: 'ms-3', displayName: 'Mallory', mail: 'ada@example.com' },
      { idToken: { tid: 'evil-tenant', email: 'ada@example.com' } }
    )
    await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    const verified = await completeOAuth(client, 'microsoft')
    assertRedirect(verified.response, '/start')
    const contoso = await User.findByOrFail('email', 'ada@contoso.com')
    assert.equal(verified.response.session('auth_web'), contoso.id)
    assert.isNotNull(contoso.emailVerifiedAt)

    // Without it, the email's owner has to confirm.
    const unverified = await completeOAuth(client, 'microsoft')
    assertRedirect(unverified.response, '/auth/check-email')
    assert.notExists(unverified.response.session('auth_web'))
    assert.isNull(await SocialAccount.findBy('providerUserId', 'ms-3'))
    assert.lengthOf(links.sent(), 1)
  })

  test('Facebook: an email is confirmed before linking or signing up, the same either way', async ({
    client,
    assert,
  }) => {
    providers.facebook({ id: 'fb-1', name: 'Mallory', email: 'ada@example.com' })
    providers.facebook({ id: 'fb-2', name: 'Grace Hopper', email: 'grace@example.com' })
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    // Nothing is linked or signed in: the email's owner gets a link instead.
    const existing = await completeOAuth(client, 'facebook')
    assertRedirect(existing.response, '/auth/check-email')
    assert.notExists(existing.response.session('auth_web'))
    assert.lengthOf(await SocialAccount.all(), 0)
    assert.equal(links.sent().at(-1)!.purpose, 'login')

    // Only when the owner uses the link is Facebook linked to their account.
    const linked = await redeemMagicLink(client, links.lastPath())
    assertRedirect(linked, '/chats')
    const account = await SocialAccount.findByOrFail('provider', 'facebook')
    assert.equal(account.userId, ada.id)
    assert.equal(account.providerUserId, 'fb-1')

    // A new email gets the same response, with a signup link.
    const fresh = await completeOAuth(client, 'facebook')
    assertRedirect(fresh.response, '/auth/check-email')
    assert.isNull(await User.findBy('email', 'grace@example.com'))
    assert.equal(links.sent().at(-1)!.purpose, 'signup')

    const signedUp = await redeemMagicLink(client, links.lastPath())
    assertRedirect(signedUp, '/start')
    // The provider's name prefills the name step.
    assert.equal(signedUp.session('auth.suggested_name'), 'Grace Hopper')
    const grace = await User.findByOrFail('email', 'grace@example.com')
    assert.isNotNull(grace.emailVerifiedAt)
    const graceAccount = await SocialAccount.findByOrFail('userId', grace.id)
    assert.equal(graceAccount.provider, 'facebook')
  })

  test('Facebook: within the email cooldown, no link is sent and the user is told why', async ({
    client,
    assert,
  }) => {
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
})
