/**
 * Key backup: how a user gets their identity and history key onto a new
 * browser without the server ever being able to read them.
 *
 *   AMK (Account Master Key, 32 random bytes)
 *     └─ wraps "secrets": IK_sig, IK_dh, HK (history key)
 *   AMK is wrapped once per unlock method, each with its own KEK:
 *     passkey     KEK = HKDF(WebAuthn PRF output)
 *     recovery    KEK = HKDF(32-byte recovery key)
 *     passphrase  KEK = HKDF(PBKDF2-SHA256(passphrase, 600k iterations))
 *     password    KEK = HKDF(Argon2id(login password), see password.ts)
 *
 * Every wrap is AES-256-GCM with associated data naming the user and the
 * purpose, so the server can't swap one user's blob for another's or pass
 * a passphrase wrap off as a passkey wrap.
 */
import { type Bytes, concat, fromB64, lp, randomBytes, toB64, utf8, fromUtf8 } from './bytes.js'
import type { IdentitySecrets } from './keys.js'
import {
  GCM_IV_LEN,
  PBKDF2_ITERATIONS,
  aesGcmDecrypt,
  aesGcmEncrypt,
  hkdf,
  pbkdf2,
} from './primitives.js'

export type UnlockKind = 'passkey' | 'recovery' | 'passphrase' | 'password'

export type AccountSecrets = IdentitySecrets & { historyKey: Bytes }

/** Stored on the server as-is. */
export type WrappedBlob = { iv: string; ct: string }

export type KdfParams = { iterations?: number }

const wrapAd = (userId: string, purpose: string) =>
  lp(utf8('Chatter-v1/backup'), utf8(userId), utf8(purpose))

async function seal(key: Bytes, plaintext: Uint8Array, ad: Uint8Array): Promise<WrappedBlob> {
  const iv = randomBytes(GCM_IV_LEN)
  return { iv: toB64(iv), ct: toB64(await aesGcmEncrypt(key, iv, plaintext, ad)) }
}

async function open(key: Bytes, blob: WrappedBlob, ad: Uint8Array) {
  return aesGcmDecrypt(key, fromB64(blob.iv), fromB64(blob.ct), ad)
}

export function newAccountMasterKey() {
  return randomBytes(32)
}

export function newHistoryKey() {
  return randomBytes(32)
}

export async function wrapSecrets(amk: Bytes, userId: string, secrets: AccountSecrets) {
  const key = hkdf(amk, new Uint8Array(32), 'Chatter-v1/secrets', 32)
  const plaintext = concat(secrets.sigSecret, secrets.dhSecret, secrets.pqSeed, secrets.historyKey)
  return seal(key, plaintext, wrapAd(userId, 'secrets'))
}

export async function unwrapSecrets(
  amk: Bytes,
  userId: string,
  blob: WrappedBlob
): Promise<AccountSecrets> {
  const key = hkdf(amk, new Uint8Array(32), 'Chatter-v1/secrets', 32)
  const plaintext = await open(key, blob, wrapAd(userId, 'secrets'))
  if (plaintext.length !== 128) throw new Error('Malformed secrets')
  return {
    sigSecret: plaintext.slice(0, 32),
    dhSecret: plaintext.slice(32, 64),
    pqSeed: plaintext.slice(64, 96),
    historyKey: plaintext.slice(96, 128),
  }
}

function kek(material: Uint8Array, salt: Uint8Array, kind: UnlockKind) {
  return hkdf(material, salt, `Chatter-v1/kek/${kind}`, 32)
}

/** The most iterations a browser will run (the server accepts no more either). */
export const PBKDF2_MAX_ITERATIONS = 10_000_000

/**
 * Derives the KEK input for a method. Passkeys and recovery keys are
 * already high-entropy; passphrases are stretched with PBKDF2 first.
 */
export async function unlockMaterial(
  kind: UnlockKind,
  secret: Uint8Array | string,
  salt: Uint8Array,
  params: KdfParams
): Promise<Bytes> {
  if (kind === 'passphrase') {
    if (typeof secret !== 'string') throw new Error('Passphrase must be a string')
    const iterations = params.iterations ?? PBKDF2_ITERATIONS
    // Refuse weak parameters the server might try to slip in, and ones so
    // high they would hang the browser.
    if (iterations < PBKDF2_ITERATIONS) throw new Error('PBKDF2 iteration count too low')
    if (iterations > PBKDF2_MAX_ITERATIONS) throw new Error('PBKDF2 iteration count too high')
    return pbkdf2(secret, salt, iterations)
  }
  if (typeof secret === 'string' || secret.length < 32) throw new Error('Key material too short')
  return Uint8Array.from(secret)
}

export async function wrapAmk(
  amk: Bytes,
  userId: string,
  kind: UnlockKind,
  material: Uint8Array,
  salt: Uint8Array
) {
  return seal(kek(material, salt, kind), amk, wrapAd(userId, `amk/${kind}`))
}

export async function unwrapAmk(
  userId: string,
  kind: UnlockKind,
  material: Uint8Array,
  salt: Uint8Array,
  blob: WrappedBlob
) {
  const amk = await open(kek(material, salt, kind), blob, wrapAd(userId, `amk/${kind}`))
  if (amk.length !== 32) throw new Error('Malformed master key')
  return amk
}

/* ------------------------------ Recovery key ------------------------------ */

// Crockford base32: no I, L, O, U, so it's hard to misread when typed back.
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export function newRecoveryKey() {
  return randomBytes(32)
}

/** 52 characters in groups of four, e.g. `7K2D-…`. */
export function formatRecoveryKey(bytes: Uint8Array) {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += CROCKFORD[(value << (5 - bits)) & 31]
  return out.match(/.{1,4}/g)!.join('-')
}

export function parseRecoveryKey(text: string): Bytes {
  const clean = text.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0')
  if (clean.length !== 52) throw new Error('A recovery key has 52 characters')
  const out = new Uint8Array(32)
  let bits = 0
  let value = 0
  let index = 0
  for (const char of clean) {
    const digit = CROCKFORD.indexOf(char)
    if (digit === -1) throw new Error('The recovery key has an invalid character')
    value = ((value << 5) | digit) & 0xffff
    bits += 5
    if (bits >= 8 && index < 32) {
      out[index++] = (value >>> (bits - 8)) & 0xff
      bits -= 8
    }
  }
  return out
}

/* -------------------------------- History -------------------------------- */

const historyAd = (conversationId: string, messageId: string) =>
  lp(utf8('Chatter-v1/history'), utf8(conversationId), utf8(messageId))

/**
 * Encrypts a decrypted message for the user's own history archive, keyed
 * per message so ciphertexts can't be moved between messages or chats.
 */
export async function sealHistory(
  historyKey: Bytes,
  conversationId: string,
  messageId: string,
  item: unknown
) {
  const ad = historyAd(conversationId, messageId)
  const key = hkdf(historyKey, new Uint8Array(32), ad, 32)
  const blob = await seal(key, utf8(JSON.stringify(item)), ad)
  return `${blob.iv}.${blob.ct}`
}

export async function openHistory<T>(
  historyKey: Bytes,
  conversationId: string,
  messageId: string,
  sealed: string
) {
  const [iv, ct] = sealed.split('.')
  if (!iv || !ct) throw new Error('Malformed history item')
  const ad = historyAd(conversationId, messageId)
  const key = hkdf(historyKey, new Uint8Array(32), ad, 32)
  return JSON.parse(fromUtf8(await open(key, { iv, ct }, ad))) as T
}
