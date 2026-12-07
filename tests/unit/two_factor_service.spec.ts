import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import TwoFactorService from '#services/two_factor_service'
import { enableTwoFactor, totpCode } from '#tests/helpers'

test.group('TwoFactorService', (group) => {
  group.each.setup(() => testUtils.db().truncate())

  test('turns on only with a valid code from the app', async ({ assert }) => {
    const user = await User.create({ email: 'ada@example.com' })
    const secret = TwoFactorService.newSecret()

    assert.isNull(await TwoFactorService.enable(user, secret, '000000'))
    assert.isFalse(user.hasTwoFactor)

    const codes = await TwoFactorService.enable(user, secret, totpCode(secret))
    assert.lengthOf(codes!, 8)
    assert.isTrue(user.hasTwoFactor)
  })

  test('stores the secret encrypted and recovery codes hashed', async ({ assert }) => {
    const user = await User.create({ email: 'ada@example.com' })
    const { secret, recoveryCodes } = await enableTwoFactor(user)

    await user.refresh()
    assert.notInclude(user.twoFactorSecret!, secret)
    for (const code of recoveryCodes) {
      assert.notInclude(user.twoFactorRecoveryCodes!, code)
    }
  })

  test('accepts a code from the app once, then rejects it as a replay', async ({ assert }) => {
    const user = await User.create({ email: 'ada@example.com' })
    const { secret } = await enableTwoFactor(user)

    const next = totpCode(secret, 1)
    assert.isTrue(await TwoFactorService.verify(user, next))
    assert.isFalse(await TwoFactorService.verify(user, next))
  })

  test('rejects a wrong code', async ({ assert }) => {
    const user = await User.create({ email: 'ada@example.com' })
    await enableTwoFactor(user)

    assert.isFalse(await TwoFactorService.verify(user, '123456'))
  })

  test('each recovery code works once', async ({ assert }) => {
    const user = await User.create({ email: 'ada@example.com' })
    const { recoveryCodes } = await enableTwoFactor(user)

    // Spacing and case don't matter when typing a recovery code.
    assert.isTrue(await TwoFactorService.verify(user, ` ${recoveryCodes[0].toUpperCase()} `))
    assert.isFalse(await TwoFactorService.verify(user, recoveryCodes[0]))
    assert.isTrue(await TwoFactorService.verify(user, recoveryCodes[1]))
  })

  test('turning it off forgets the secret and codes', async ({ assert }) => {
    const user = await User.create({ email: 'ada@example.com' })
    const { secret } = await enableTwoFactor(user)

    await TwoFactorService.disable(user)
    await user.refresh()

    assert.isFalse(user.hasTwoFactor)
    assert.isNull(user.twoFactorSecret)
    assert.isFalse(await TwoFactorService.verify(user, totpCode(secret, 1)))
  })
})
