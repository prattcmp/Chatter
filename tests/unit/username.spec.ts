import { test } from '@japa/runner'
import {
  USERNAME_MAX,
  isUsernameAddress,
  normalizeUsername,
  usernameAddress,
  usernameProblem,
} from '#shared/username'
import { addressHash, normalizeAddress } from '#shared/chat/address_proof'

test.group('Usernames / rules', () => {
  test('lowercase, with or without its @, says what is wrong, and never looks like an email', ({
    assert,
  }) => {
    assert.equal(normalizeUsername('Ada'), 'ada')
    assert.equal(normalizeUsername('  @Ada_Lovelace1 '), 'ada_lovelace1')
    assert.equal(normalizeUsername('a'.repeat(USERNAME_MAX)), 'a'.repeat(USERNAME_MAX))

    // Says what is wrong in words.
    assert.equal(usernameProblem('ab'), 'Use at least 3 characters.')
    assert.equal(usernameProblem('1abc'), 'Start with a letter.')
    assert.equal(usernameProblem('ab-c'), 'Use only letters, numbers and underscores.')
    assert.equal(usernameProblem('support'), "That username can't be used.")
    assert.isNull(usernameProblem('grace'))

    // As an address it needs its @, and never looks like an email or a number.
    assert.equal(usernameAddress('@Grace'), '@grace')
    assert.isNull(usernameAddress('grace'))
    assert.isNull(usernameAddress('@1'))
    assert.isTrue(isUsernameAddress(' @grace'))
    assert.isFalse(isUsernameAddress('grace@example.com'))

    assert.equal(normalizeAddress('@Grace'), '@grace')
    assert.isNull(normalizeAddress('@no'))
    assert.equal(normalizeAddress('Grace@Example.com'), 'grace@example.com')
    assert.equal(normalizeAddress('(202) 555-0123'), '+12025550123')
    assert.notEqual(addressHash('@grace'), addressHash('grace'))
  })

  test('refuses {0}')
    .with([
      '',
      '@',
      'ab',
      'a'.repeat(USERNAME_MAX + 1),
      '1ada',
      '_ada',
      'ada.lovelace',
      'ada-lovelace',
      'ada lovelace',
      'ada@example.com',
      '@@ada',
      'adá',
      'аda', // Cyrillic а
      '+15551234567',
      'admin',
      'Chatter',
    ])
    .run(({ assert }, typed) => {
      assert.isNull(normalizeUsername(typed))
      assert.isString(usernameProblem(typed))
    })
})
