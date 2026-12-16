import { test } from '@japa/runner'
import User from '#models/user'
import TwoFactorService from '#services/two_factor_service'
import { totpCode, resetDatabase } from '#tests/helpers'

test.group('TwoFactorService', (group) => {
  group.each.setup(resetDatabase)

  test('turns on only with a valid code, storing the secret encrypted and codes hashed', async ({
    assert,
  }) => {
    const user = await User.create({ email: 'ada@example.com' })
    const secret = TwoFactorService.newSecret()

    assert.isNull(await TwoFactorService.enable(user, secret, '000000'))
    assert.isFalse(user.hasTwoFactor)

    const recoveryCodes = await TwoFactorService.enable(user, secret, totpCode(secret))
    assert.lengthOf(recoveryCodes!, 8)
    assert.isTrue(user.hasTwoFactor)

    await user.refresh()
    assert.notInclude(user.twoFactorSecret!, secret)
    for (const code of recoveryCodes!) {
      assert.notInclude(user.twoFactorRecoveryCodes!, code)
    }
  })

  test('app and recovery codes each work once; turning it off forgets them', async ({
    assert,
  }) => {
    const user = await User.create({ email: 'ada@example.com' })
    const secret = TwoFactorService.newSecret()
    const recoveryCodes = (await TwoFactorService.enable(user, secret, totpCode(secret)))!

    assert.isFalse(await TwoFactorService.verify(user, '123456'))
    const next = totpCode(secret, 1)
    assert.isTrue(await TwoFactorService.verify(user, next))
    // A replay.
    assert.isFalse(await TwoFactorService.verify(user, next))

    // Spacing and case don't matter when typing a recovery code.
    assert.isTrue(await TwoFactorService.verify(user, ` ${recoveryCodes[0].toUpperCase()} `))
    assert.isFalse(await TwoFactorService.verify(user, recoveryCodes[0]))
    assert.isTrue(await TwoFactorService.verify(user, recoveryCodes[1]))

    await TwoFactorService.disable(user)
    await user.refresh()
    assert.isFalse(user.hasTwoFactor)
    assert.isNull(user.twoFactorSecret)
    assert.isNull(user.twoFactorRecoveryCodes)
    assert.isFalse(await TwoFactorService.verify(user, recoveryCodes[2]))
  })
})
