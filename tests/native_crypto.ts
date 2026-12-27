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

/** The app's own, which these fall back to. */
export const own = { X25519: { ...X25519 }, Ed25519: { ...Ed25519 }, MLDSA87: { ...MLDSA87 } }

/**
 * Anything Node can't do is left to the app's own: a malformed key, or
 * ML-DSA itself, which needs OpenSSL 3.5 and which Node 24 has been seen to
 * refuse for a whole run ("provider signature not supported").
 */
function orOwn<T>(native: () => T, fallback: () => T): T {
  try {
    return native()
  } catch {
    return fallback()
  }
}

const nativeX25519: typeof X25519 = {
  generate(): KeyPair {
    const secretKey = copy(randomBytes(32))
    return { publicKey: this.publicKeyOf(secretKey), secretKey }
  },
  publicKeyOf: (secretKey) =>
    orOwn(
      () => x.rawPublic(x.secret(secretKey)),
      () => own.X25519.publicKeyOf(secretKey)
    ),
  dh: (secretKey, publicKey) =>
    orOwn(
      () =>
        copy(diffieHellman({ privateKey: x.secret(secretKey), publicKey: x.public(publicKey) })),
      () => own.X25519.dh(secretKey, publicKey)
    ),
}

const nativeEd25519: typeof Ed25519 = {
  generate(): KeyPair {
    const secretKey = copy(randomBytes(32))
    return { publicKey: this.publicKeyOf(secretKey), secretKey }
  },
  publicKeyOf: (secretKey) =>
    orOwn(
      () => ed.rawPublic(ed.secret(secretKey)),
      () => own.Ed25519.publicKeyOf(secretKey)
    ),
  sign: (secretKey, message) =>
    orOwn(
      () => copy(sign(null, message, ed.secret(secretKey))),
      () => own.Ed25519.sign(secretKey, message)
    ),
  verify: (publicKey, message, signature) =>
    orOwn(
      () => verify(null, message, ed.public(publicKey), signature),
      () => own.Ed25519.verify(publicKey, message, signature)
    ),
}

/** Its secret key is the seed, not the expanded key: nothing but `sign` reads it. */
const nativeMldsa87: typeof MLDSA87 = {
  generate: (seed = randomBytes(32)) => ({
    publicKey: orOwn(
      () => mldsa.rawPublic(mldsa.secret(seed)),
      () => own.MLDSA87.generate(seed).publicKey
    ),
    secretKey: copy(seed),
  }),
  sign: (seed, message) =>
    orOwn(
      () => copy(sign(null, message, mldsa.secret(seed))),
      () => own.MLDSA87.sign(own.MLDSA87.generate(seed).secretKey, message)
    ),
  verify: (publicKey, message, signature) =>
    orOwn(
      () => verify(null, message, mldsa.public(publicKey), signature),
      () => own.MLDSA87.verify(publicKey, message, signature)
    ),
}

export const native = { X25519: nativeX25519, Ed25519: nativeEd25519, MLDSA87: nativeMldsa87 }

/** Puts Node's own in the app's place. Returns the undo. */
export function useNativeCrypto() {
  const put = (from: typeof own) => {
    Object.assign(X25519, from.X25519)
    Object.assign(Ed25519, from.Ed25519)
    Object.assign(MLDSA87, from.MLDSA87)
  }
  put(native)
  return () => put(own)
}
