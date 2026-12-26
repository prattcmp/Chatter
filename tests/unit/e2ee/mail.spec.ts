import { test } from '@japa/runner'
import { randomBytes, utf8 } from '#shared/e2ee/bytes'
import { generateIdentity } from '#shared/e2ee/keys'
import {
  batchKeyOwner,
  deriveMailKeys,
  itemKey,
  mailKeyId,
  newBatchKey,
  newSalt,
  openBatchKey,
  openBytes,
  openJson,
  sealBytes,
  sealJson,
  signMailKey,
  verifyMailKey,
} from '#shared/e2ee/mail'

test.group('E2EE / stored mail', () => {
  test('every device works out the same key pair, and only from the history key', ({ assert }) => {
    const historyKey = randomBytes(32)
    const one = deriveMailKeys(historyKey)
    const other = deriveMailKeys(Uint8Array.from(historyKey))
    assert.deepEqual(one, other)
    assert.equal(one.id, mailKeyId(one.public))
    assert.notEqual(one.id, deriveMailKeys(randomBytes(32)).id)
  })

  test('what’s sealed to the public key opens with the private one alone', async ({ assert }) => {
    const keys = deriveMailKeys(randomBytes(32))
    const batch = newBatchKey(keys.public)
    const salt = newSalt()
    const sealed = await sealJson(itemKey(batch.key, salt), 'head', { subject: 'Hello' })

    assert.equal(batchKeyOwner(batch.sealed), keys.id)
    const opened = itemKey(openBatchKey(keys, batch.sealed), salt)
    assert.deepEqual(await openJson(opened, 'head', sealed), { subject: 'Hello' })

    assert.throws(() => openBatchKey(deriveMailKeys(randomBytes(32)), batch.sealed))
    // Claiming it's for this key doesn't make it so.
    const stranger = newBatchKey(deriveMailKeys(randomBytes(32)).public)
    const relabeled = [keys.id, ...stranger.sealed.split('.').slice(1)].join('.')
    assert.notDeepEqual(openBatchKey(keys, relabeled), stranger.key)
  })

  test('an item’s key opens that item only, and each part only as itself', async ({ assert }) => {
    const { key } = newBatchKey(deriveMailKeys(randomBytes(32)).public)
    const [mine, next] = [itemKey(key, newSalt()), itemKey(key, newSalt())]
    const file = await sealBytes(mine, 'file', utf8('contents'))
    assert.deepEqual(await openBytes(mine, 'file', file), utf8('contents'))
    await assert.rejects(() => openBytes(next, 'file', file))
    await assert.rejects(() => openBytes(mine, 'meta', file))
    file[file.length - 1] ^= 1
    await assert.rejects(() => openBytes(mine, 'file', file))
  })

  test('the server can tell a key the account signed from one it didn’t', ({ assert }) => {
    const identity = generateIdentity()
    const { public: key } = deriveMailKeys(randomBytes(32))
    const signature = signMailKey(identity.secrets, '7', key)
    assert.isTrue(verifyMailKey(identity.public, '7', key, signature))
    assert.isFalse(verifyMailKey(identity.public, '8', key, signature))
    assert.isFalse(verifyMailKey(generateIdentity().public, '7', key, signature))
    const swapped = deriveMailKeys(randomBytes(32)).public
    assert.isFalse(verifyMailKey(identity.public, '7', swapped, signature))
    assert.isFalse(verifyMailKey(identity.public, '7', { x: 'AA', pq: 'AA' }, signature))
  })
})
