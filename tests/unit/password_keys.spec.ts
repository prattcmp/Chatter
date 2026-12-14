import { test } from '@japa/runner'
import { fromB64, randomBytes, toB64 } from '#shared/e2ee/bytes'
import {
  LOGIN_KDF,
  challengeMessage,
  decodeLoginKey,
  derivePasswordKeys,
  passwordProblem,
  sameLoginKey,
  signChallenge,
  verifyChallenge,
} from '#shared/e2ee/password'
import { hkdf } from '#shared/e2ee/primitives'

// Fast parameters for unit tests only; the app always uses LOGIN_KDF.
const FAST = { m: 256, t: 1, p: 1 }
const EMAIL = 'ada@example.com'

test.group('Password-derived keys', () => {
  test('the app uses Argon2id at 64 MiB, 3 passes', ({ assert }) => {
    assert.deepEqual(LOGIN_KDF, { m: 65536, t: 3, p: 1 })
  })

  test('derivation is deterministic and salted by the email', async ({ assert }) => {
    const a = await derivePasswordKeys('correct horse', EMAIL, FAST)
    const b = await derivePasswordKeys('correct horse', ' ADA@example.com ', FAST)
    const other = await derivePasswordKeys('correct horse', 'grace@example.com', FAST)
    const wrong = await derivePasswordKeys('correct horsf', EMAIL, FAST)

    assert.isTrue(sameLoginKey(a.publicKey, b.publicKey))
    assert.deepEqual(a.unlock, b.unlock)
    assert.isFalse(sameLoginKey(a.publicKey, other.publicKey))
    assert.isFalse(sameLoginKey(a.publicKey, wrong.publicKey))
  })

  test('passwords are Unicode-normalized', async ({ assert }) => {
    // "é" precomposed vs. "e" + combining accent.
    const a = await derivePasswordKeys('café-password', EMAIL, FAST)
    const b = await derivePasswordKeys('café-password', EMAIL, FAST)
    assert.isTrue(sameLoginKey(a.publicKey, b.publicKey))
  })

  test('the unlock value is separate from the login key', async ({ assert }) => {
    const keys = await derivePasswordKeys('correct horse', EMAIL, FAST)
    assert.lengthOf(keys.unlock, 32)
    assert.notDeepEqual(keys.unlock, keys.signer.edSecret)
    assert.notDeepEqual(keys.unlock, keys.signer.pqSeed)
    // Nothing public equals or contains it.
    const published = JSON.stringify(keys.publicKey)
    assert.notInclude(published, toB64(keys.unlock))
    // And it isn't some other public derivation of the same secrets.
    assert.notDeepEqual(keys.unlock, hkdf(keys.signer.edSecret, new Uint8Array(32), 'x', 32))
  })

  test('a signature verifies only for its purpose, email and nonce', async ({ assert }) => {
    const keys = await derivePasswordKeys('correct horse', EMAIL, FAST)
    const key = decodeLoginKey(keys.publicKey)!
    const nonce = randomBytes(32)
    const sig = signChallenge(keys.signer, 'login', EMAIL, nonce)

    assert.isTrue(verifyChallenge(key, 'login', EMAIL, nonce, sig))
    assert.isTrue(verifyChallenge(key, 'login', 'Ada@Example.com', nonce, sig))
    assert.isFalse(verifyChallenge(key, 'confirm', EMAIL, nonce, sig))
    assert.isFalse(verifyChallenge(key, 'login', 'grace@example.com', nonce, sig))
    assert.isFalse(verifyChallenge(key, 'login', EMAIL, randomBytes(32), sig))
  })

  test('both halves of the hybrid signature must verify', async ({ assert }) => {
    const keys = await derivePasswordKeys('correct horse', EMAIL, FAST)
    const other = await derivePasswordKeys('another one', EMAIL, FAST)
    const key = decodeLoginKey(keys.publicKey)!
    const nonce = randomBytes(32)
    const good = signChallenge(keys.signer, 'login', EMAIL, nonce)
    const bad = signChallenge(other.signer, 'login', EMAIL, nonce)

    assert.isFalse(verifyChallenge(key, 'login', EMAIL, nonce, { ed: good.ed, pq: bad.pq }))
    assert.isFalse(verifyChallenge(key, 'login', EMAIL, nonce, { ed: bad.ed, pq: good.pq }))
    assert.isFalse(verifyChallenge(key, 'login', EMAIL, nonce, { ed: good.ed, pq: '' }))
    assert.isFalse(verifyChallenge(key, 'login', EMAIL, nonce, undefined))

    // A key with one half swapped for another user's is useless too.
    const mixed = decodeLoginKey({ ed: keys.publicKey.ed, pq: other.publicKey.pq })!
    assert.isFalse(verifyChallenge(mixed, 'login', EMAIL, nonce, good))
  })

  test('malformed login keys and nonces are refused', ({ assert }) => {
    assert.isNull(decodeLoginKey({ ed: 'abc', pq: 'def' }))
    assert.isNull(decodeLoginKey(null))
    assert.throws(() => challengeMessage('login', EMAIL, new Uint8Array(16)))
    assert.lengthOf(fromB64(toB64(randomBytes(32))), 32)
  })
})

test.group('New password strength', () => {
  test('turns away passwords that are quick to guess offline', ({ assert }) => {
    const id = 'ada.lovelace@example.com'
    for (const weak of [
      'short1!',
      'password123',
      'Password1!',
      'qwertyuiop',
      'iloveyou99',
      'ada.lovelace2024!',
      'aaaaaaaaaaaa',
      'abcdefghijkl',
      '98765432',
      'lowercase',
    ]) {
      assert.isString(passwordProblem(weak, id), weak)
    }
    assert.isString(passwordProblem('call 555-1234 now!', 'tel:+15555551234'))
  })

  test('takes long passphrases and mixed shorter ones', ({ assert }) => {
    for (const fine of [
      'correct horse battery staple',
      'Tr0ub4dor&3',
      'blue-kettle-91',
      'mY7#q2Lp',
    ]) {
      assert.isNull(passwordProblem(fine, 'ada@example.com'), fine)
    }
  })
})
