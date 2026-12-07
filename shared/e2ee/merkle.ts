/**
 * Merkle trees over a batch of one-time prekeys, so one (large) hybrid
 * signature on the root covers every key in an upload. Each key carries
 * its audit path: the sibling hashes from its leaf up to the root.
 *
 *   leaf = SHA-256(0x00 ‖ data)      node = SHA-256(0x01 ‖ left ‖ right)
 *
 * The 0x00/0x01 prefixes keep a leaf from ever being passed off as an
 * inner node (second-preimage defense, as in RFC 6962). A level with an odd
 * number of nodes promotes its last node unchanged; the verifier knows
 * from (index, count) when that happens, so paths carry real siblings only.
 */
import { type Bytes, concat, equal } from './bytes.js'
import { ProtocolError, sha256Hash } from './primitives.js'

export const MAX_BATCH = 1024

const leafHash = (data: Uint8Array) => sha256Hash(concat(new Uint8Array([0]), data))
const nodeHash = (left: Uint8Array, right: Uint8Array) =>
  sha256Hash(concat(new Uint8Array([1]), left, right))

/** The root and every leaf's audit path. */
export function buildTree(leaves: Uint8Array[]): { root: Bytes; paths: Bytes[][] } {
  if (leaves.length === 0 || leaves.length > MAX_BATCH) throw new Error('Invalid batch size')
  let level = leaves.map(leafHash)
  // positions[i] = where leaf i's ancestor sits in the current level
  const positions = leaves.map((_, i) => i)
  const paths: Bytes[][] = leaves.map(() => [])

  while (level.length > 1) {
    for (let i = 0; i < leaves.length; i++) {
      const pos = positions[i]
      const sibling = pos % 2 === 0 ? pos + 1 : pos - 1
      if (sibling < level.length) paths[i].push(level[sibling])
      positions[i] = Math.floor(pos / 2)
    }
    const next: Bytes[] = []
    for (let j = 0; j < level.length; j += 2) {
      next.push(j + 1 < level.length ? nodeHash(level[j], level[j + 1]) : level[j])
    }
    level = next
  }
  return { root: level[0], paths }
}

/** Recomputes the root from a leaf and its path; throws if it doesn't match. */
export function verifyPath(
  leaf: Uint8Array,
  index: number,
  count: number,
  path: Uint8Array[],
  root: Uint8Array
) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_BATCH)
    throw new ProtocolError('Invalid batch size')
  if (!Number.isInteger(index) || index < 0 || index >= count)
    throw new ProtocolError('Invalid leaf index')

  let hash = leafHash(leaf)
  let pos = index
  let size = count
  let used = 0
  while (size > 1) {
    const promoted = pos === size - 1 && size % 2 === 1
    if (!promoted) {
      const sibling = path[used++]
      if (!sibling || sibling.length !== 32) throw new ProtocolError('Invalid Merkle path')
      hash = pos % 2 === 0 ? nodeHash(hash, sibling) : nodeHash(sibling, hash)
    }
    pos = Math.floor(pos / 2)
    size = Math.ceil(size / 2)
  }
  if (used !== path.length || !equal(hash, root))
    throw new ProtocolError('Prekey is not in its signed batch')
}
