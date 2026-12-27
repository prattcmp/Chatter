/**
 * Thin, typed wrappers around the audited primitives:
 *
 * - @noble/curves: X25519 (key agreement), Ed25519 (signatures)
 * - @noble/post-quantum: ML-KEM-1024 (FIPS 203)
 * - @noble/hashes: HKDF / HMAC over SHA-256, SHA-512
 * - WebCrypto: AES-256-GCM, PBKDF2
 *
 * Nothing above this file touches a primitive directly, so swapping an
 * implementation (e.g. to native WebCrypto ML-KEM once browsers ship it)
 * is a one-file change.
 */
import { ed25519, x25519 } from '@noble/curves/ed25519.js'
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js'
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js'
import { hkdf as nobleHkdf } from '@noble/hashes/hkdf.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256, sha512 } from '@noble/hashes/sha2.js'
import { type Bytes, copy, utf8 } from './bytes.js'

export const X25519_LEN = 32
export const ED25519_PUB_LEN = 32
export const ED25519_SIG_LEN = 64
export const MLKEM_EK_LEN = 1568
export const MLKEM_DK_LEN = 3168
export const MLKEM_CT_LEN = 1568
export const MLKEM_SEED_LEN = 64
export const MLDSA_PUB_LEN = 2592
export const MLDSA_SIG_LEN = 4627
export const MLDSA_SEED_LEN = 32
export const AES_KEY_LEN = 32
export const GCM_IV_LEN = 12

export type KeyPair = { publicKey: Bytes; secretKey: Bytes }

export const X25519 = {
  generate(): KeyPair {
    const { publicKey, secretKey } = x25519.keygen()
    return { publicKey: copy(publicKey), secretKey: copy(secretKey) }
  },
  publicKeyOf(secretKey: Uint8Array): Bytes {
    return copy(x25519.getPublicKey(secretKey))
  },
  /** Throws on low-order / invalid public keys (all-zero shared secret). */
  dh(secretKey: Uint8Array, publicKey: Uint8Array): Bytes {
    return copy(x25519.getSharedSecret(secretKey, publicKey))
  },
}

export const Ed25519 = {
  generate(): KeyPair {
    const { publicKey, secretKey } = ed25519.keygen()
    return { publicKey: copy(publicKey), secretKey: copy(secretKey) }
  },
  publicKeyOf(secretKey: Uint8Array): Bytes {
    return copy(ed25519.getPublicKey(secretKey))
  },
  sign(secretKey: Uint8Array, message: Uint8Array): Bytes {
    return copy(ed25519.sign(message, secretKey))
  },
  verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
    try {
      // zip215: false = strict RFC 8032 verification (no malleable encodings).
      return ed25519.verify(signature, message, publicKey, { zip215: false })
    } catch {
      return false
    }
  },
}

export const MLKEM1024 = {
  generate(): KeyPair {
    const { publicKey, secretKey } = ml_kem1024.keygen()
    return { publicKey: copy(publicKey), secretKey: copy(secretKey) }
  },
  /** The same pair every time from the same 64-byte seed (FIPS 203's d and z). */
  fromSeed(seed: Uint8Array): KeyPair {
    if (seed.length !== MLKEM_SEED_LEN) throw new Error('ML-KEM seed must be 64 bytes')
    const { publicKey, secretKey } = ml_kem1024.keygen(seed)
    return { publicKey: copy(publicKey), secretKey: copy(secretKey) }
  },
  encapsulate(publicKey: Uint8Array): { ciphertext: Bytes; sharedSecret: Bytes } {
    const { cipherText, sharedSecret } = ml_kem1024.encapsulate(publicKey)
    return { ciphertext: copy(cipherText), sharedSecret: copy(sharedSecret) }
  },
  /** ML-KEM decapsulation never throws on a bad ciphertext (implicit rejection). */
  decapsulate(ciphertext: Uint8Array, secretKey: Uint8Array): Bytes {
    if (ciphertext.length !== MLKEM_CT_LEN) throw new Error('Invalid ML-KEM ciphertext length')
    return copy(ml_kem1024.decapsulate(ciphertext, secretKey))
  },
}

/**
 * ML-DSA-87 (FIPS 204, NIST category 5). Keys are kept as a 32-byte seed
 * and expanded when needed: keygen from a seed is deterministic.
 */
export const MLDSA87 = {
  generate(seed: Uint8Array = globalThis.crypto.getRandomValues(new Uint8Array(32))): KeyPair {
    if (seed.length !== MLDSA_SEED_LEN) throw new Error('ML-DSA seed must be 32 bytes')
    const { publicKey, secretKey } = ml_dsa87.keygen(seed)
    return { publicKey: copy(publicKey), secretKey: copy(secretKey) }
  },
  sign(secretKey: Uint8Array, message: Uint8Array): Bytes {
    return copy(ml_dsa87.sign(message, secretKey))
  },
  verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
    try {
      return ml_dsa87.verify(signature, message, publicKey)
    } catch {
      return false
    }
  },
}

export function hkdf(ikm: Uint8Array, salt: Uint8Array, info: string | Uint8Array, length: number) {
  const infoBytes = typeof info === 'string' ? utf8(info) : info
  return copy(nobleHkdf(sha256, ikm, salt, infoBytes, length))
}

export function hmacSha256(key: Uint8Array, message: Uint8Array): Bytes {
  return copy(hmac(sha256, key, message))
}

export function sha256Hash(data: Uint8Array): Bytes {
  return copy(sha256(data))
}

export function sha512Hash(data: Uint8Array): Bytes {
  return copy(sha512(data))
}

function subtle() {
  const s = globalThis.crypto?.subtle
  if (!s) throw new Error('WebCrypto is unavailable (a secure context is required)')
  return s
}

async function aesKey(rawKey: Uint8Array, usage: 'encrypt' | 'decrypt') {
  if (rawKey.length !== AES_KEY_LEN) throw new Error('AES-256 key must be 32 bytes')
  return subtle().importKey('raw', copy(rawKey), { name: 'AES-GCM' }, false, [usage])
}

export async function aesGcmEncrypt(
  rawKey: Uint8Array,
  iv: Uint8Array,
  plaintext: Uint8Array,
  ad: Uint8Array
): Promise<Bytes> {
  const key = await aesKey(rawKey, 'encrypt')
  const out = await subtle().encrypt(
    { name: 'AES-GCM', iv: copy(iv), additionalData: copy(ad), tagLength: 128 },
    key,
    copy(plaintext)
  )
  return new Uint8Array(out)
}

/** Throws `DecryptError` on any authentication failure. */
export async function aesGcmDecrypt(
  rawKey: Uint8Array,
  iv: Uint8Array,
  ciphertext: Uint8Array,
  ad: Uint8Array
): Promise<Bytes> {
  const key = await aesKey(rawKey, 'decrypt')
  try {
    const out = await subtle().decrypt(
      { name: 'AES-GCM', iv: copy(iv), additionalData: copy(ad), tagLength: 128 },
      key,
      copy(ciphertext)
    )
    return new Uint8Array(out)
  } catch {
    throw new DecryptError('Message failed authentication')
  }
}

/** Same as above but with a non-extractable CryptoKey (local storage key). */
export async function aesGcmEncryptWithKey(key: CryptoKey, iv: Uint8Array, data: Uint8Array) {
  return new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: copy(iv) }, key, copy(data)))
}

export async function aesGcmDecryptWithKey(key: CryptoKey, iv: Uint8Array, data: Uint8Array) {
  try {
    return new Uint8Array(
      await subtle().decrypt({ name: 'AES-GCM', iv: copy(iv) }, key, copy(data))
    )
  } catch {
    throw new DecryptError('Local data failed authentication')
  }
}

export const PBKDF2_ITERATIONS = 600_000

/** PBKDF2-HMAC-SHA256 (OWASP 2023+ recommendation: 600k iterations). */
export async function pbkdf2(
  password: string,
  salt: Uint8Array,
  iterations = PBKDF2_ITERATIONS
): Promise<Bytes> {
  // NFKC so the same passphrase typed on different keyboards/OSes matches.
  const material = await subtle().importKey(
    'raw',
    utf8(password.normalize('NFKC')),
    'PBKDF2',
    false,
    ['deriveBits']
  )
  const bits = await subtle().deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: copy(salt), iterations },
    material,
    256
  )
  return new Uint8Array(bits)
}

export class DecryptError extends Error {
  name = 'DecryptError'
}

export class ProtocolError extends Error {
  name = 'ProtocolError'
}
