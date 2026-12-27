import { test } from '@japa/runner'
import {
  assertPublicHost,
  BlockedAddressError,
  isPrivateAddress,
  publicLookup,
  resolvePublicHost,
} from '#services/public_net'

test.group('Connections to the public internet only', () => {
  test('{0} is private: {1}')
    .with([
      ['127.0.0.1', true],
      ['10.0.0.8', true],
      ['172.16.0.1', true],
      ['172.32.0.1', false],
      ['192.168.1.1', true],
      ['169.254.169.254', true],
      ['100.64.0.1', true],
      ['0.0.0.0', true],
      ['8.8.8.8', false],
      ['93.184.216.34', false],
      ['::1', true],
      ['::', true],
      ['fd00::1', true],
      ['fe80::1', true],
      ['::ffff:10.0.0.1', true],
      ['::ffff:a00:1', true],
      ['::ffff:127.0.0.1', true],
      ['::ffff:8.8.8.8', false],
      // Private addresses reached through a translator.
      ['64:ff9b::a00:1', true],
      ['2002:a00:1::', true],
      ['2606:4700:4700::1111', false],
      ['not an address', true],
    ] as const)
    .run(({ assert }, [address, expected]) =>
      assert.equal(isPrivateAddress(address), expected, address)
    )

  test('an address in a URL, or a name that leads to this machine, is refused', async ({
    assert,
  }) => {
    assert.throws(() => assertPublicHost('[::1]'))
    assert.throws(() => assertPublicHost('192.168.0.1'))
    assert.doesNotThrow(() => assertPublicHost('example.com'))
    assert.doesNotThrow(() => assertPublicHost('127.0.0.1', true))

    // A name that leads to this machine is refused.
    await assert.rejects(() => resolvePublicHost('localhost'))
    await assert.rejects(
      () =>
        new Promise((resolve, reject) =>
          publicLookup()('localhost', {}, (error, address) =>
            error ? reject(error) : resolve(address)
          )
        ),
      BlockedAddressError
    )
    const { address, servername } = await resolvePublicHost('localhost', true)
    assert.include(['127.0.0.1', '::1'], address)
    assert.equal(servername, 'localhost')
  })
})
