/**
 * The same algorithms as shared/e2ee/primitives.ts, from Node's OpenSSL.
 *
 * The app runs them in JavaScript, because browsers lack some of them, and
 * signing and key generation took most of the functional suite's time.
 * Functional tests are about the server and the chat client, so they use
 * these. Unit and browser tests keep the app's own, and
 * tests/unit/e2ee/native_crypto.spec.ts checks that the two agree.
 */
import {
  type KeyObject,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  randomBytes,
  sign,
  verify,
} from 'node:crypto'
import { type Bytes, copy } from '#shared/e2ee/bytes'
import { Ed25519, type KeyPair, MLDSA87, X25519 } from '#shared/e2ee/primitives'

/** An algorithm's fixed DER around a raw key: PKCS #8 (private) and SPKI (public). */
function keysOf(pkcs8: string, spki: string) {
  const [secretStart, publicStart] = [pkcs8, spki].map((hex) => Buffer.from(hex, 'hex'))
  return {
    secret: (raw: Uint8Array) =>
      createPrivateKey({ key: Buffer.concat([secretStart, raw]), format: 'der', type: 'pkcs8' }),
    public: (raw: Uint8Array) =>
      createPublicKey({ key: Buffer.concat([publicStart, raw]), format: 'der', type: 'spki' }),
    /** The raw public key of a private one. */
    rawPublic: (secret: KeyObject): Bytes =>
      copy(
        createPublicKey(secret).export({ format: 'der', type: 'spki' }).subarray(publicStart.length)
      ),
  }
}

const ed = keysOf('302e020100300506032b657004220420', '302a300506032b6570032100')
const x = keysOf('302e020100300506032b656e04220420', '302a300506032b656e032100')
const mldsa = keysOf(
  '3034020100300b0609608648016503040313042280' + '20',
  '30820a32300b060960864801650304031303820a2100'
)

function verifies(key: () => KeyObject, message: Uint8Array, signature: Uint8Array) {
  try {
    return verify(null, message, key(), signature)
  } catch {
    return false
  }
}

const nativeX25519: typeof X25519 = {
  generate(): KeyPair {
    const secretKey = copy(randomBytes(32))
    return { publicKey: this.publicKeyOf(secretKey), secretKey }
  },
  publicKeyOf: (secretKey) => x.rawPublic(x.secret(secretKey)),
  dh: (secretKey, publicKey) =>
    copy(diffieHellman({ privateKey: x.secret(secretKey), publicKey: x.public(publicKey) })),
}

const nativeEd25519: typeof Ed25519 = {
  generate(): KeyPair {
    const secretKey = copy(randomBytes(32))
    return { publicKey: this.publicKeyOf(secretKey), secretKey }
  },
  publicKeyOf: (secretKey) => ed.rawPublic(ed.secret(secretKey)),
  sign: (secretKey, message) => copy(sign(null, message, ed.secret(secretKey))),
  verify: (publicKey, message, signature) =>
    verifies(() => ed.public(publicKey), message, signature),
}

/** Its secret key is the seed, not the expanded key: nothing but `sign` reads it. */
const nativeMldsa87: typeof MLDSA87 = {
  generate(seed = randomBytes(32)): KeyPair {
    if (seed.length !== 32) throw new Error('ML-DSA seed must be 32 bytes')
    return { publicKey: mldsa.rawPublic(mldsa.secret(seed)), secretKey: copy(seed) }
  },
  sign: (seed, message) => copy(sign(null, message, mldsa.secret(seed))),
  verify: (publicKey, message, signature) =>
    verifies(() => mldsa.public(publicKey), message, signature),
}

export const native = { X25519: nativeX25519, Ed25519: nativeEd25519, MLDSA87: nativeMldsa87 }

/** Whether this Node's OpenSSL (3.5 or newer) has ML-DSA. */
export function hasNativeCrypto() {
  try {
    nativeMldsa87.generate()
    return true
  } catch {
    return false
  }
}

/** Puts Node's own in the app's place, where Node has them. Returns the undo. */
export function useNativeCrypto() {
  if (!hasNativeCrypto()) return () => {}
  const original = { X25519: { ...X25519 }, Ed25519: { ...Ed25519 }, MLDSA87: { ...MLDSA87 } }
  const put = (from: typeof original) => {
    Object.assign(X25519, from.X25519)
    Object.assign(Ed25519, from.Ed25519)
    Object.assign(MLDSA87, from.MLDSA87)
  }
  put(native)
  return () => put(original)
}
