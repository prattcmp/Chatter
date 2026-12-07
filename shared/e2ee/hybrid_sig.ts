/**
 * Hybrid signatures: Ed25519 *and* ML-DSA-87 over the same message. A
 * signature only verifies if both halves do, so forging one means breaking
 * both schemes: Ed25519 still protects if ML-DSA turns out weaker than
 * hoped, and ML-DSA protects against quantum computers.
 */
import { fromB64Len, toB64 } from './bytes.js'
import { ED25519_SIG_LEN, Ed25519, MLDSA87, MLDSA_SIG_LEN } from './primitives.js'

export type HybridSig = { ed: string; pq: string }

export type HybridSigner = { edSecret: Uint8Array; pqSeed: Uint8Array }
export type HybridVerifier = { ed: Uint8Array; pq: Uint8Array }

export function signHybrid(signer: HybridSigner, message: Uint8Array): HybridSig {
  const pq = MLDSA87.generate(signer.pqSeed)
  try {
    return {
      ed: toB64(Ed25519.sign(signer.edSecret, message)),
      pq: toB64(MLDSA87.sign(pq.secretKey, message)),
    }
  } finally {
    pq.secretKey.fill(0)
  }
}

export function verifyHybrid(
  keys: HybridVerifier,
  message: Uint8Array,
  sig: HybridSig | undefined
) {
  if (!sig || typeof sig.ed !== 'string' || typeof sig.pq !== 'string') return false
  let ed: Uint8Array
  let pq: Uint8Array
  try {
    ed = fromB64Len(sig.ed, ED25519_SIG_LEN, 'signature')
    pq = fromB64Len(sig.pq, MLDSA_SIG_LEN, 'signature')
  } catch {
    return false
  }
  // Evaluate both (no short-circuit), then require both.
  const edOk = Ed25519.verify(keys.ed, message, ed)
  const pqOk = MLDSA87.verify(keys.pq, message, pq)
  return edOk && pqOk
}
