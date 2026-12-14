/**
 * PQXDH key agreement (Signal's spec, revision 3), instantiated with
 * X25519, SHA-256 and ML-KEM-1024, plus a signed handshake (Chatter v2):
 *
 *   DH1 = DH(IK_A, SPK_B)   DH2 = DH(EK_A, IK_B)   DH3 = DH(EK_A, SPK_B)
 *   DH4 = DH(EK_A, OPK_B)   (only when a one-time prekey was available)
 *   (CT, SS) = ML-KEM-1024.Encaps(PQPK_B)
 *   SK = HKDF(F ‖ DH1 ‖ DH2 ‖ DH3 ‖ [DH4] ‖ SS)
 *
 * Secrecy: a classical attacker must break X25519 and a quantum attacker
 * must break ML-KEM to learn SK.
 *
 * Authentication: Bob's prekeys carry hybrid (Ed25519 + ML-DSA-87)
 * signatures, so only Bob can decapsulate. Alice signs the handshake
 * transcript with her hybrid identity key, so nobody (even with a quantum
 * computer) can start a session in her name. Trade-off, chosen on purpose:
 * Bob can prove that Alice's device started a session with him (not what
 * was said), which Signal's unsigned PQXDH keeps deniable.
 */
import { type Bytes, concat, fromB64Len, lp, toB64, u32, utf8, wipe } from './bytes.js'
import {
  type DecodedIdentity,
  type DeviceSecrets,
  type HybridSig,
  type IdentityKeys,
  type PublicIdentity,
  type VerifiedBundle,
  signWithIdentity,
  verifyIdentity,
  verifyWithIdentity,
} from './keys.js'
import {
  type KeyPair,
  MLKEM1024,
  MLKEM_CT_LEN,
  ProtocolError,
  X25519,
  X25519_LEN,
  hkdf,
} from './primitives.js'

const INFO = 'Chatter_PQXDH_v2_X25519_SHA-256_ML-KEM-1024'
const F = new Uint8Array(32).fill(0xff)
const ZERO_SALT = new Uint8Array(32)

export const SID_LEN = 16

/** Sent (in the clear) with the first messages of a session. */
export type InitMessage = {
  /** Sender identity and device. */
  identity: PublicIdentity
  deviceId: string
  /** Ephemeral X25519 key. */
  ek: string
  spkId: number
  opkId?: number
  pqId: number
  pqOneTime: boolean
  /** ML-KEM ciphertext. */
  pqCt: string
  /** The initiator's hybrid signature over the handshake transcript. */
  sig: HybridSig
}

export type SessionSecret = {
  sk: Bytes
  /** Public session id (derived from SK, so it can't be chosen by the server). */
  sid: Bytes
  /** AEAD associated data binding both identities and devices. */
  ad: Bytes
}

const identityLp = (identity: DecodedIdentity) => lp(identity.sig, identity.dh, identity.pq)

export function associatedData(
  initiator: DecodedIdentity,
  initiatorDevice: string,
  responder: DecodedIdentity,
  responderDevice: string
): Bytes {
  return lp(
    utf8('Chatter-v2/ad'),
    identityLp(initiator),
    utf8(initiatorDevice),
    identityLp(responder),
    utf8(responderDevice)
  )
}

/** Everything the initiator signs: who, to whom, and every handshake value. */
function transcript(
  initiator: DecodedIdentity,
  initiatorDevice: string,
  responder: DecodedIdentity,
  responderDevice: string,
  init: Omit<InitMessage, 'identity' | 'deviceId' | 'sig'>
) {
  return lp(
    utf8('Chatter-v2/pqxdh-init'),
    identityLp(initiator),
    utf8(initiatorDevice),
    identityLp(responder),
    utf8(responderDevice),
    fromB64Len(init.ek, X25519_LEN, 'ephemeral key'),
    u32(init.spkId),
    init.opkId === undefined ? new Uint8Array(0) : u32(init.opkId),
    u32(init.pqId),
    new Uint8Array([init.pqOneTime ? 1 : 0]),
    fromB64Len(init.pqCt, MLKEM_CT_LEN, 'PQ ciphertext')
  )
}

function deriveSecret(parts: Uint8Array[]) {
  const okm = hkdf(concat(F, ...parts), ZERO_SALT, INFO, 32 + SID_LEN)
  return { sk: okm.slice(0, 32), sid: okm.slice(32) }
}

/** Alice's side. `bundle` must already be verified (see `verifyBundle`). */
export function initiate(
  self: { identity: IdentityKeys; deviceId: string },
  bundle: VerifiedBundle
): SessionSecret & { init: InitMessage } {
  const ek = X25519.generate()
  const ikA = self.identity.secrets.dhSecret

  const dh1 = X25519.dh(ikA, bundle.spk.pub)
  const dh2 = X25519.dh(ek.secretKey, bundle.identity.dh)
  const dh3 = X25519.dh(ek.secretKey, bundle.spk.pub)
  const dh4 = bundle.opk ? X25519.dh(ek.secretKey, bundle.opk.pub) : null
  const { ciphertext, sharedSecret } = MLKEM1024.encapsulate(bundle.pq.pub)

  const parts = dh4 ? [dh1, dh2, dh3, dh4, sharedSecret] : [dh1, dh2, dh3, sharedSecret]
  const { sk, sid } = deriveSecret(parts)
  wipe(dh1, dh2, dh3, dh4, sharedSecret, ek.secretKey)

  const own = verifyIdentity(self.identity.public)
  const fields = {
    ek: toB64(ek.publicKey),
    spkId: bundle.spk.id,
    opkId: bundle.opk?.id,
    pqId: bundle.pq.id,
    pqOneTime: bundle.pq.oneTime,
    pqCt: toB64(ciphertext),
  }
  const sig = signWithIdentity(
    self.identity.secrets,
    transcript(own, self.deviceId, bundle.identity, bundle.deviceId, fields)
  )
  return {
    sk,
    sid,
    ad: associatedData(own, self.deviceId, bundle.identity, bundle.deviceId),
    init: { identity: self.identity.public, deviceId: self.deviceId, ...fields, sig },
  }
}

/**
 * Bob's side. Checks Alice's signature on the handshake before computing
 * anything. Returns the one-time prekeys used, which the caller deletes
 * only once the first message has decrypted (so a forged init can't burn
 * them). Throws if a referenced prekey doesn't exist (already used).
 */
export function respond(
  self: { identity: IdentityKeys; deviceId: string; secrets: DeviceSecrets },
  init: InitMessage
): SessionSecret & {
  peerIdentity: DecodedIdentity
  spk: KeyPair
  consumed: { opkId?: number; pqOpkId?: number }
} {
  const peer = verifyIdentity(init.identity)
  const own = verifyIdentity(self.identity.public)
  if (typeof init.deviceId !== 'string' || init.deviceId.length > 64) {
    throw new ProtocolError('Invalid device id')
  }
  if (
    !verifyWithIdentity(peer, transcript(peer, init.deviceId, own, self.deviceId, init), init.sig)
  ) {
    throw new ProtocolError('Handshake signature is invalid')
  }

  const secrets = self.secrets
  // The current signed prekeys, or ones a rotation replaced not long ago.
  const generations = [secrets, ...(secrets.previous ?? [])]
  const spkKey = generations.map((g) => g.spk).find((k) => k.id === init.spkId)
  if (!spkKey) throw new ProtocolError('Unknown signed prekey')

  let opkSecret: Bytes | undefined
  if (init.opkId !== undefined) {
    opkSecret = secrets.opks[init.opkId]
    if (!opkSecret) throw new ProtocolError('Unknown or used one-time prekey')
  }
  const pqSecret = init.pqOneTime
    ? secrets.pqOpks[init.pqId]
    : generations.map((g) => g.pqLastResort).find((k) => k.id === init.pqId)?.secret
  if (!pqSecret) throw new ProtocolError('Unknown or used PQ prekey')

  const ek = fromB64Len(init.ek, X25519_LEN, 'ephemeral key')
  const dh1 = X25519.dh(spkKey.secret, peer.dh)
  const dh2 = X25519.dh(self.identity.secrets.dhSecret, ek)
  const dh3 = X25519.dh(spkKey.secret, ek)
  const dh4 = opkSecret ? X25519.dh(opkSecret, ek) : null
  const ss = MLKEM1024.decapsulate(fromB64Len(init.pqCt, MLKEM_CT_LEN, 'PQ ciphertext'), pqSecret)

  const parts = dh4 ? [dh1, dh2, dh3, dh4, ss] : [dh1, dh2, dh3, ss]
  const { sk, sid } = deriveSecret(parts)
  wipe(dh1, dh2, dh3, dh4, ss)

  return {
    sk,
    sid,
    ad: associatedData(peer, init.deviceId, own, self.deviceId),
    peerIdentity: peer,
    /** The signed prekey this message used: the ratchet starts from it. */
    spk: { publicKey: spkKey.pub, secretKey: spkKey.secret },
    consumed: { opkId: init.opkId, pqOpkId: init.pqOneTime ? init.pqId : undefined },
  }
}
