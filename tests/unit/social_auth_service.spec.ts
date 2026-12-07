import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import type { AllyUserContract } from '@adonisjs/ally/types'
import User from '#models/user'
import SocialAccount from '#models/social_account'
import SocialAuthService, {
  SocialEmailUnconfirmed,
  SocialLoginRefused,
} from '#services/social_auth_service'

/**
 * Builds the user object an Ally driver returns after OAuth.
 */
function allyUser(overrides: Partial<AllyUserContract<any>> = {}): AllyUserContract<any> {
  return {
    id: 'provider-123',
    nickName: 'Ada',
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    avatarUrl: null,
    emailVerificationState: 'verified',
    token: { token: 'access-token', type: 'bearer' },
    original: {},
    ...overrides,
  }
}

test.group('SocialAuthService.resolveUser', (group) => {
  group.each.setup(() => testUtils.db().truncate())

  test('returns the linked user for a known provider identity', async ({ assert }) => {
    const user = await User.create({ email: 'ada@example.com' })
    await SocialAccount.create({
      userId: user.id,
      provider: 'google',
      providerUserId: 'provider-123',
    })

    // Even an unverified email logs in once the identity is linked.
    const { user: resolved } = await SocialAuthService.resolveUser(
      'google',
      allyUser({ email: 'changed@example.com', emailVerificationState: 'unverified' })
    )

    assert.equal(resolved.id, user.id)
  })

  test('links an existing account when the provider verified the email', async ({ assert }) => {
    const user = await User.create({ email: 'ada@example.com' })

    const { user: resolved } = await SocialAuthService.resolveUser('google', allyUser())

    assert.equal(resolved.id, user.id)
    assert.isNotNull(resolved.emailVerifiedAt)
    const account = await SocialAccount.findByOrFail('userId', user.id)
    assert.equal(account.provider, 'google')
    assert.equal(account.providerUserId, 'provider-123')
  })

  test('an unverified email links nothing until its owner confirms it', async ({ assert }) => {
    await User.create({ email: 'ada@example.com' })

    // Pre-hijacking guard: the provider didn't prove the email, so nothing is linked yet.
    await assert.rejects(
      () =>
        SocialAuthService.resolveUser(
          'microsoft',
          allyUser({ emailVerificationState: 'unsupported' })
        ),
      SocialEmailUnconfirmed
    )
    assert.lengthOf(await SocialAccount.all(), 0)
  })

  test('an unverified email creates no account either', async ({ assert }) => {
    let error: unknown
    try {
      await SocialAuthService.resolveUser(
        'facebook',
        allyUser({ email: 'New@Example.com', emailVerificationState: 'unsupported' })
      )
    } catch (caught) {
      error = caught
    }

    // The caller emails a link carrying this identity; it's linked once used.
    assert.instanceOf(error, SocialEmailUnconfirmed)
    const unconfirmed = error as SocialEmailUnconfirmed
    assert.equal(unconfirmed.email, 'new@example.com')
    assert.deepEqual(unconfirmed.link, {
      provider: 'facebook',
      providerUserId: 'provider-123',
      suggestedName: 'Ada Lovelace',
    })
    assert.lengthOf(await User.all(), 0)
  })

  test('a verified email creates a new user', async ({ assert }) => {
    const { user: resolved, suggestedName } = await SocialAuthService.resolveUser(
      'google',
      allyUser({ email: 'New@Example.com' })
    )

    // No name until it's confirmed on /start; the provider's name is only a suggestion.
    await resolved.refresh()
    assert.isNull(resolved.fullName)
    assert.equal(suggestedName, 'Ada Lovelace')

    // Emails are stored lowercased; the provider vouched for it, so it's verified.
    assert.equal(resolved.email, 'new@example.com')
    assert.isNotNull(resolved.emailVerifiedAt)
    assert.isFalse(resolved.hasPassword)
    assert.lengthOf(await SocialAccount.query().where('userId', resolved.id), 1)
  })

  test('marks new users verified when the provider says so', async ({ assert }) => {
    const { user: resolved } = await SocialAuthService.resolveUser('google', allyUser())
    assert.isNotNull(resolved.emailVerifiedAt)
  })

  test('refuses when the provider shares no email', async ({ assert }) => {
    await assert.rejects(
      () => SocialAuthService.resolveUser('facebook', allyUser({ email: null })),
      SocialLoginRefused
    )
    assert.lengthOf(await User.all(), 0)
  })
})
