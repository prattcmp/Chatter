import env from '#start/env'
import type User from '#models/user'
import { utf8 } from '#shared/e2ee/bytes'
import { signHybrid } from '#shared/e2ee/hybrid_sig'
import { hkdf } from '#shared/e2ee/primitives'
import {
  type AddressProof,
  type PublicKeyB64,
  PROOF_DAYS,
  addressHash,
  proofMessage,
  signerFromSeed,
} from '#shared/chat/address_proof'

/**
 * Vouches for an account's verified addresses, so people can allowlist
 * them (see shared/chat/address_proof.ts).
 *
 * Nothing is stored or logged: not the key it signs, not who asked, not
 * when. The signing key comes from APP_KEY, so there's no table for it.
 */
export default class AddressProofService {
  private static cached: ReturnType<typeof signerFromSeed> | null = null

  private static keys() {
    this.cached ??= signerFromSeed(
      hkdf(
        utf8(env.get('APP_KEY').release()),
        new Uint8Array(32),
        'Chatter-address-v1/server-key',
        64
      )
    )
    return this.cached
  }

  static publicKey(): PublicKeyB64 {
    return this.keys().key
  }

  /**
   * Only addresses the account has shown it owns: phone numbers and
   * usernames always are. A username someone lets go is held for 30 days
   * (UsernameService), far longer than a proof lasts, so a proof never
   * vouches for a name that someone else has.
   */
  static addressesOf(user: User) {
    return [
      user.emailVerifiedAt ? user.email : null,
      user.phone,
      user.username ? `@${user.username}` : null,
    ].filter((a): a is string => Boolean(a))
  }

  static issue(user: User, key: PublicKeyB64): AddressProof {
    const hashes = this.addressesOf(user).map((a) => addressHash(a.toLowerCase()))
    const expires = new Date(Date.now() + PROOF_DAYS * 86_400_000).toISOString()
    const sig = signHybrid(this.keys().signer, proofMessage(key, hashes, expires))
    return { key, hashes, expires, sig }
  }
}
