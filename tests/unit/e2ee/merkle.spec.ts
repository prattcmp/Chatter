import { test } from '@japa/runner'
import { randomBytes } from '#shared/e2ee/bytes'
import { buildTree, verifyPath } from '#shared/e2ee/merkle'
import { generateIdentity, generateOneTimePrekeys, verifyOneTimeUpload } from '#shared/e2ee/keys'
import { decodeIdentity } from '#shared/e2ee/keys'

test.group('E2EE / Merkle batches', () => {
  test('every leaf verifies for every batch size (odd levels included)', ({ assert }) => {
    for (let count = 1; count <= 33; count++) {
      const leaves = Array.from({ length: count }, () => randomBytes(40))
      const { root, paths } = buildTree(leaves)
      leaves.forEach((leaf, index) => {
        assert.doesNotThrow(() => verifyPath(leaf, index, count, paths[index], root))
      })
    }
  })

  test('a wrong leaf, index, count, path or root is rejected', ({ assert }) => {
    const leaves = Array.from({ length: 7 }, () => randomBytes(40))
    const { root, paths } = buildTree(leaves)
    assert.throws(() => verifyPath(randomBytes(40), 2, 7, paths[2], root))
    assert.throws(() => verifyPath(leaves[2], 3, 7, paths[2], root))
    // The count decides where promotion happens (it's also signed in the batch).
    assert.throws(() => verifyPath(leaves[6], 6, 8, paths[6], root))
    assert.throws(() => verifyPath(leaves[2], 2, 7, paths[3], root))
    assert.throws(() => verifyPath(leaves[2], 2, 7, [...paths[2], randomBytes(32)], root))
    assert.throws(() => verifyPath(leaves[2], 2, 7, paths[2].slice(1), root))
    assert.throws(() => verifyPath(leaves[2], 2, 7, paths[2], randomBytes(32)))
    assert.throws(() => verifyPath(leaves[2], 7, 7, paths[2], root))
  })

  test('an inner node can never pass as a leaf', ({ assert }) => {
    // With domain-separated hashing, the hash of two leaves isn't a leaf.
    const leaves = Array.from({ length: 4 }, () => randomBytes(40))
    const { root, paths } = buildTree(leaves)
    const fakeLeaf = new Uint8Array([...paths[1][0], ...paths[0][0]])
    assert.throws(() => verifyPath(fakeLeaf, 0, 2, [paths[2][1]], root))
  })

  test('a signed upload verifies, and any tampering is caught', ({ assert }) => {
    const identity = generateIdentity()
    const decoded = decodeIdentity(identity.public)
    const { upload } = generateOneTimePrekeys(identity.secrets, 'device-a', 5)
    assert.equal(upload.batch.count, 10)
    assert.doesNotThrow(() => verifyOneTimeUpload(decoded, 'device-a', upload))

    // Signed for another device, or by another identity.
    assert.throws(() => verifyOneTimeUpload(decoded, 'device-b', upload))
    const stranger = decodeIdentity(generateIdentity().public)
    assert.throws(() => verifyOneTimeUpload(stranger, 'device-a', upload))
    // A key swapped for another, or an X25519 key passed off as ML-KEM.
    const other = generateOneTimePrekeys(identity.secrets, 'device-a', 5).upload
    assert.throws(() =>
      verifyOneTimeUpload(decoded, 'device-a', {
        ...upload,
        opks: [other.opks[0], ...upload.opks.slice(1)],
      })
    )
    assert.throws(() =>
      verifyOneTimeUpload(decoded, 'device-a', {
        ...upload,
        opks: upload.pqOpks,
        pqOpks: upload.opks,
      })
    )
    // Keys missing from the batch.
    assert.throws(() =>
      verifyOneTimeUpload(decoded, 'device-a', { ...upload, opks: upload.opks.slice(1) })
    )
  })
})
