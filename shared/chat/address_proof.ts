/**
 * Verified addresses, for allowlists. Someone who writes under their
 * account name can show that they own an email or phone number, so the
 * person they write to can let them through without a request.
 *
 *   proof key  a key pair derived from the sender's account keys, the same
 *              in all their browsers. Its public half only ever appears in
 *              proofs, never anywhere else the server could see it.
 *   proof      the server's signature over the proof key and hashes of the
 *              account's verified addresses. Signed on request and not
 *              stored: the server keeps no record of who asked.
 *   claim      the proof plus the proof key's signature over one chat and
 *              one invited person's place in it. Only inside the encrypted
 *              invitation, so only that person sees it, and they can't pass
 *              it on as their own: they can't sign for another chat.
 *
 * The hashes aren't secret from the reader. Anyone can hash a guess and
 * compare, and phone numbers are few enough to guess them all. A username
 * is hashed as `@name`, so it can never match an email or a number.
 */
import { type Bytes, fromB64Len, lp, toB64, utf8 } from '../e2ee/bytes.js'
import { type HybridSig, signHybrid, verifyHybrid } from '../e2ee/hybrid_sig.js'
import { type IdentitySecrets, type PublicIdentity, identityBytes } from '../e2ee/keys.js'
import {
  ED25519_PUB_LEN,
  Ed25519,
  MLDSA87,
  MLDSA_PUB_LEN,
  hkdf,
  sha256Hash,
} from '../e2ee/primitives.js'
import { normalizePhone } from '../phone.js'
import { isUsernameAddress, usernameAddress } from '../username.js'

const label = (purpose: string) => utf8(`Chatter-address-v1/${purpose}`)

/**
 * How long a proof lasts. A changed address stops being vouched for by then:
 * a proof can't be taken back, so this is how long one outlives an address
 * the account removed or lost. Browsers renew theirs daily, so it's short.
 */
export const PROOF_DAYS = 3
/** Fetch a new one when less than this is left (one is used while more than half of it is). */
export const PROOF_RENEW_MS = 2 * 86_400_000

export type PublicKeyB64 = { ed: string; pq: string }
export type AddressProof = { key: PublicKeyB64; hashes: string[]; expires: string; sig: HybridSig }
export type AddressClaim = { proof: AddressProof; sig: HybridSig }

/** An email (lowercased), a US/Canadian number (E.164) or `@username`, else null. */
export function normalizeAddress(input: string): string | null {
  const typed = input.trim().toLowerCase()
  if (isUsernameAddress(typed)) return usernameAddress(typed)
  if (typed.includes('@')) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed) && typed.length <= 254 ? typed : null
  }
  // Both countries we support are +1, so a number without it is still clear.
  return normalizePhone(typed, 'US')
}

export function addressHash(address: string) {
  return toB64(sha256Hash(lp(label('address'), utf8(address))))
}

/** Hybrid key pair from 64 bytes of seed: Ed25519 then ML-DSA-87. */
export function signerFromSeed(seed: Uint8Array) {
  const signer = { edSecret: seed.slice(0, 32), pqSeed: seed.slice(32, 64) }
  const key: PublicKeyB64 = {
    ed: toB64(Ed25519.publicKeyOf(signer.edSecret)),
    pq: toB64(MLDSA87.generate(signer.pqSeed).publicKey),
  }
  return { signer, key }
}

/** The sender's proof key, from their account keys. */
export function proofKeyOf(account: IdentitySecrets) {
  const secret = lp(account.sigSecret, account.dhSecret, account.pqSeed)
  return signerFromSeed(hkdf(secret, new Uint8Array(32), label('proof-key'), 64))
}

function decodeKey(key: PublicKeyB64) {
  return {
    ed: fromB64Len(key.ed, ED25519_PUB_LEN, 'key'),
    pq: fromB64Len(key.pq, MLDSA_PUB_LEN, 'key'),
  }
}

/** What the server signs. */
export function proofMessage(key: PublicKeyB64, hashes: string[], expires: string): Bytes {
  return lp(label('proof'), utf8(key.ed), utf8(key.pq), utf8(expires), ...hashes.map(utf8))
}

function claimMessage(chatId: string, memberId: string, sender: PublicIdentity) {
  return lp(label('claim'), utf8(chatId), utf8(memberId), identityBytes(sender))
}

export const proofUsable = (proof: AddressProof | null, now = Date.now()) =>
  Boolean(proof && proof.hashes.length && Date.parse(proof.expires) - now > PROOF_RENEW_MS / 2)

/** Sent by whoever started the chat, for the person in place `memberId`. */
export function makeClaim(
  account: IdentitySecrets,
  proof: AddressProof,
  chatId: string,
  memberId: string,
  sender: PublicIdentity
): AddressClaim {
  const { signer } = proofKeyOf(account)
  return { proof, sig: signHybrid(signer, claimMessage(chatId, memberId, sender)) }
}

/**
 * The verified address hashes in a claim, or none if anything about it is
 * wrong. Never throws: a bad claim just means no allowlist match.
 */
export function claimedHashes(
  serverKey: PublicKeyB64,
  claim: AddressClaim | undefined,
  chatId: string,
  memberId: string,
  sender: PublicIdentity
): string[] {
  try {
    if (!claim?.proof) return []
    const { key, hashes, expires, sig } = claim.proof
    if (!Array.isArray(hashes) || hashes.length > 4) return []
    if (!hashes.every((h) => typeof h === 'string') || typeof expires !== 'string') return []
    if (!(Date.parse(expires) > Date.now())) return []
    if (!verifyHybrid(decodeKey(serverKey), proofMessage(key, hashes, expires), sig)) return []
    if (!verifyHybrid(decodeKey(key), claimMessage(chatId, memberId, sender), claim.sig)) return []
    return hashes
  } catch {
    return []
  }
}
