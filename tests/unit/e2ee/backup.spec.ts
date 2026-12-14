import { test } from '@japa/runner'
import { randomBytes } from '#shared/e2ee/bytes'
import {
  formatRecoveryKey,
  newAccountMasterKey,
  newHistoryKey,
  newRecoveryKey,
  openHistory,
  parseRecoveryKey,
  sealHistory,
  unlockMaterial,
  unwrapAmk,
  unwrapSecrets,
  wrapAmk,
  wrapSecrets,
} from '#shared/e2ee/backup'
import { generateIdentity } from '#shared/e2ee/keys'
import { PBKDF2_ITERATIONS } from '#shared/e2ee/primitives'
import { formatSafetyNumber, safetyNumber } from '#shared/e2ee/safety_number'

test.group('E2EE / backup', () => {
  test('secrets round-trip under the master key, bound to the user', async ({ assert }) => {
    const amk = newAccountMasterKey()
    const { secrets } = generateIdentity()
    const historyKey = newHistoryKey()
    const blob = await wrapSecrets(amk, '1', { ...secrets, historyKey })

    const back = await unwrapSecrets(amk, '1', blob)
    assert.deepEqual(back.sigSecret, secrets.sigSecret)
    assert.deepEqual(back.historyKey, historyKey)
    assert.deepEqual(back.pqSeed, secrets.pqSeed)
    assert.deepEqual(back.dhSecret, secrets.dhSecret)

    // Another user's id, or another key, fails.
    await assert.rejects(() => unwrapSecrets(amk, '2', blob))
    await assert.rejects(() => unwrapSecrets(newAccountMasterKey(), '1', blob))
  })

  test('the master key unwraps with each method, and only with the right secret', async ({
    assert,
  }) => {
    const amk = newAccountMasterKey()
    const salt = randomBytes(16)

    const recovery = newRecoveryKey()
    const recoveryBlob = await wrapAmk(amk, '1', 'recovery', recovery, salt)
    const typed = parseRecoveryKey(formatRecoveryKey(recovery).toLowerCase())
    assert.deepEqual(await unwrapAmk('1', 'recovery', typed, salt, recoveryBlob), amk)
    await assert.rejects(() => unwrapAmk('1', 'recovery', newRecoveryKey(), salt, recoveryBlob))
    // A blob wrapped for one method can't be unwrapped as another.
    await assert.rejects(() => unwrapAmk('1', 'passkey', recovery, salt, recoveryBlob))

    const prf = randomBytes(32)
    const passkeyBlob = await wrapAmk(amk, '1', 'passkey', prf, salt)
    assert.deepEqual(await unwrapAmk('1', 'passkey', prf, salt, passkeyBlob), amk)
  })

  test('passphrases use PBKDF2 with at least 600k iterations', async ({ assert }) => {
    const salt = randomBytes(16)
    const params = { iterations: PBKDF2_ITERATIONS }
    const material = await unlockMaterial(
      'passphrase',
      'correct horse battery staple',
      salt,
      params
    )
    assert.deepEqual(
      await unlockMaterial('passphrase', 'correct horse battery staple', salt, params),
      material
    )
    assert.notDeepEqual(await unlockMaterial('passphrase', 'wrong horse', salt, params), material)

    // A server can't downgrade the work factor.
    await assert.rejects(
      () => unlockMaterial('passphrase', 'x', salt, { iterations: 1000 }),
      /too low/
    )
    // Nor make the browser hang on an absurd one.
    await assert.rejects(
      () => unlockMaterial('passphrase', 'x', salt, { iterations: 1_000_000_000 }),
      /too high/
    )
  }).timeout(10_000)

  test('recovery keys survive formatting and common typos', ({ assert }) => {
    const key = newRecoveryKey()
    const formatted = formatRecoveryKey(key)
    assert.match(formatted, /^([0-9A-Z]{4}-){12}[0-9A-Z]{4}$/)
    const typo = formatted.replace(/1/g, 'l').replace(/0/g, 'O').replace(/-/g, ' ')
    assert.deepEqual(parseRecoveryKey(typo), key)
    assert.throws(() => parseRecoveryKey('too-short'))
  })

  test('history items are bound to their conversation and message', async ({ assert }) => {
    const hk = newHistoryKey()
    const sealed = await sealHistory(hk, '7', '42', { body: 'hi' })
    assert.deepEqual(await openHistory(hk, '7', '42', sealed), { body: 'hi' })
    await assert.rejects(() => openHistory(hk, '7', '43', sealed))
    await assert.rejects(() => openHistory(hk, '8', '42', sealed))
  })
})

test.group('E2EE / safety numbers', () => {
  test('both people see the same 60 digits; a swapped key changes them', ({ assert }) => {
    const a = generateIdentity().public
    const b = generateIdentity().public
    const number = safetyNumber(a, b)
    assert.lengthOf(number, 60)
    assert.equal(safetyNumber(b, a), number)
    assert.notEqual(safetyNumber(a, generateIdentity().public), number)
    // Swapping only the ML-DSA key changes the number too.
    assert.notEqual(safetyNumber(a, { ...b, pq: generateIdentity().public.pq }), number)
    assert.lengthOf(formatSafetyNumber(number), 12)
  })
})
