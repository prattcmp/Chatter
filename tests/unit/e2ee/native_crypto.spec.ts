import { test } from '@japa/runner'
import { randomBytes } from '#shared/e2ee/bytes'
import { native, own } from '#tests/native_crypto'

test.group('E2EE / the native algorithms functional tests use', () => {
  test('make the same keys as the app’s own, and each accepts only the other’s signatures', ({
    assert,
  }) => {
    const message = randomBytes(100)
    const seed = randomBytes(32)
    for (const name of ['Ed25519', 'MLDSA87'] as const) {
      const make = (from: typeof own) =>
        name === 'MLDSA87'
          ? from.MLDSA87.generate(seed)
          : { publicKey: from.Ed25519.publicKeyOf(seed), secretKey: seed }
      const { publicKey } = make(own)
      assert.deepEqual(make(native).publicKey, publicKey, name)
      for (const [signer, verifier] of [
        [own, native],
        [native, own],
      ]) {
        const signature = signer[name].sign(make(signer).secretKey, message)
        assert.isTrue(verifier[name].verify(publicKey, message, signature), name)
        signature[5] ^= 1
        assert.isFalse(verifier[name].verify(publicKey, message, signature), name)
      }
      // What Node can't read is left to the app's own, which says no.
      assert.isFalse(native[name].verify(new Uint8Array(3), message, new Uint8Array(3)), name)
    }
  })

  test('agree on X25519 secrets, and refuse the same bad keys', ({ assert }) => {
    const ada = native.X25519.generate()
    const bob = own.X25519.generate()
    assert.deepEqual(native.X25519.publicKeyOf(bob.secretKey), bob.publicKey)
    assert.deepEqual(own.X25519.publicKeyOf(ada.secretKey), ada.publicKey)
    assert.deepEqual(
      native.X25519.dh(ada.secretKey, bob.publicKey),
      own.X25519.dh(bob.secretKey, ada.publicKey)
    )
    assert.throws(() => native.X25519.dh(ada.secretKey, new Uint8Array(32)))
    assert.throws(() => native.MLDSA87.generate(new Uint8Array(3)))
  })
})
