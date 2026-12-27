import { test } from '@japa/runner'
import { formatAddress, formatAddressList, parseAddressList } from '#shared/mail/addresses'

test.group('Address lists', () => {
  test('reads names, bare addresses, quotes and either separator, and says what it can’t', ({
    assert,
  }) => {
    const { addresses, invalid } = parseAddressList(
      'Ada Lovelace <Ada@Example.com>; bob@example.com, "Smith, Carol" <carol@example.org>'
    )
    assert.deepEqual(invalid, [])
    assert.deepEqual(addresses, [
      { name: 'Ada Lovelace', address: 'ada@example.com' },
      { name: '', address: 'bob@example.com' },
      { name: 'Smith, Carol', address: 'carol@example.org' },
    ])

    // Points out what it cannot read.
    const { addresses: secondAddresses, invalid: secondInvalid } = parseAddressList(
      'ok@example.com, nope, a@b'
    )
    assert.lengthOf(secondAddresses, 1)
    assert.deepEqual(secondInvalid, ['nope', 'a@b'])

    // Empty is empty.
    assert.deepEqual(parseAddressList('  , ;'), { addresses: [], invalid: [] })
  })

  test('formats for headers and for editing', ({ assert }) => {
    assert.equal(
      formatAddress({ name: 'Ada "A" L', address: 'ada@example.com' }),
      '"Ada A L" <ada@example.com>'
    )
    assert.equal(formatAddress({ name: '', address: 'bob@example.com' }), 'bob@example.com')
    assert.equal(
      formatAddressList([
        { name: 'Ada', address: 'ada@example.com' },
        { name: '', address: 'bob@example.com' },
      ]),
      'Ada <ada@example.com>, bob@example.com'
    )
  })
})
