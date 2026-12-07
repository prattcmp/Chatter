/**
 * Password-derived keys (Bitwarden-style split, replay-proof).
 *
 * The browser stretches the password with Argon2id and splits the result:
 *
 *   seed   = Argon2id(NFKC(password), lp(label, passwordId))
 *   login  = hybrid Ed25519 + ML-DSA-87 key pair from HKDF(seed, …)
 *   unlock = HKDF(seed, …)   wraps the account master key ('password' method)
 *
 * The server stores only the login *public* key and checks a signature
 * over a fresh, single-use nonce it issued. It never sees the password or
 * anything that could be replayed: a captured signature is bound to a spent
 * nonce, a purpose and a password id. The unlock value never leaves the browser,
 * and no public value reveals it (separate HKDF labels).
 *
 * The salt is the account's password id (as in Bitwarden, where it's the
 * email): its email, or `tel:` and its number for a phone-only account. It's
 * whatever the person types to sign in, so logging in needs no salt lookup
 * that could reveal whether an account exists. It's fixed when the account
 * is made (users.password_id), so changing a number never breaks it. KDF parameters are a
 * constant for the same reason: per-user parameters would differ between
 * real and unknown accounts.
 */
import { argon2idAsync } from '@noble/hashes/argon2.js'
import { type Bytes, fromB64Len, lp, toB64, utf8, wipe } from './bytes.js'
import { type HybridSig, type HybridSigner, signHybrid, verifyHybrid } from './hybrid_sig.js'
import { ED25519_PUB_LEN, Ed25519, MLDSA87, MLDSA_PUB_LEN, hkdf } from './primitives.js'

export type LoginKdf = { m: number; t: number; p: number }

/** Bitwarden's Argon2id defaults: 64 MiB, 3 passes, 1 lane. */
export const LOGIN_KDF: LoginKdf = { m: 65536, t: 3, p: 1 }

export type PasswordPurpose = 'login' | 'confirm' | 'change' | 'set'
export const PASSWORD_PURPOSES: PasswordPurpose[] = ['login', 'confirm', 'change', 'set']

/** A login public key as stored on the server and sent in requests. */
export type LoginPublicKey = { ed: string; pq: string }

export type PasswordKeys = {
  signer: HybridSigner
  publicKey: LoginPublicKey
  /** 32 bytes for the 'password' unlock method. Never sent anywhere. */
  unlock: Bytes
}

export const NONCE_LEN = 32
export const MIN_PASSWORD_LENGTH = 8

const ZERO_SALT = new Uint8Array(32)

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase()
}

/**
 * A password id as it's salted. Emails are normalized exactly as before, so
 * existing passwords keep working; `tel:+1…` ids are unchanged by it.
 */
export const normalizePasswordId = normalizeEmail

const TEL = 'tel:'

/** The password id for a new account: its email, else its number. */
export function passwordIdFor(account: { email?: string | null; phone?: string | null }) {
  if (account.email) return normalizeEmail(account.email)
  if (account.phone) return `${TEL}${account.phone}`
  throw new Error('An account needs an email or a phone number')
}

/** The password id for a phone number (E.164) typed to sign in. */
export function phonePasswordId(e164: string) {
  return `${TEL}${e164}`
}

/** A password id as shown to people (password managers, passkeys). */
export function displayPasswordId(id: string) {
  return id.startsWith(TEL) ? id.slice(TEL.length) : id
}

/**
 * Derives the login key pair and the unlock value. `kdf` is only
 * overridable so unit tests can run fast; the app always uses LOGIN_KDF.
 */
export async function derivePasswordKeys(
  password: string,
  passwordId: string,
  kdf: LoginKdf = LOGIN_KDF
): Promise<PasswordKeys> {
  const salt = lp(utf8('Chatter-v2/password-salt'), utf8(normalizePasswordId(passwordId)))
  const seed = await argon2idAsync(utf8(password.normalize('NFKC')), salt, { ...kdf, dkLen: 32 })
  const edSecret = hkdf(seed, ZERO_SALT, 'Chatter-v2/password/login-ed25519', 32)
  const pqSeed = hkdf(seed, ZERO_SALT, 'Chatter-v2/password/login-ml-dsa', 32)
  const unlock = hkdf(seed, ZERO_SALT, 'Chatter-v2/password/unlock', 32)
  wipe(seed)

  const pq = MLDSA87.generate(pqSeed)
  pq.secretKey.fill(0)
  return {
    signer: { edSecret, pqSeed },
    publicKey: { ed: toB64(Ed25519.publicKeyOf(edSecret)), pq: toB64(pq.publicKey) },
    unlock,
  }
}

export function challengeMessage(purpose: PasswordPurpose, passwordId: string, nonce: Uint8Array) {
  if (nonce.length !== NONCE_LEN) throw new Error('Invalid nonce')
  return lp(
    utf8('Chatter-v2/password-auth'),
    utf8(purpose),
    utf8(normalizePasswordId(passwordId)),
    nonce
  )
}

export function signChallenge(
  signer: HybridSigner,
  purpose: PasswordPurpose,
  passwordId: string,
  nonce: Uint8Array
): HybridSig {
  return signHybrid(signer, challengeMessage(purpose, passwordId, nonce))
}

/** Decodes a login public key, or returns null if it's malformed. */
export function decodeLoginKey(key: LoginPublicKey | undefined | null) {
  if (!key || typeof key.ed !== 'string' || typeof key.pq !== 'string') return null
  try {
    return {
      ed: fromB64Len(key.ed, ED25519_PUB_LEN, 'login key'),
      pq: fromB64Len(key.pq, MLDSA_PUB_LEN, 'login key'),
    }
  } catch {
    return null
  }
}

/** Both halves must verify (see verifyHybrid). */
export function verifyChallenge(
  key: { ed: Uint8Array; pq: Uint8Array },
  purpose: PasswordPurpose,
  passwordId: string,
  nonce: Uint8Array,
  sig: HybridSig | undefined
) {
  return verifyHybrid(key, challengeMessage(purpose, passwordId, nonce), sig)
}

export function sameLoginKey(
  a: LoginPublicKey | null | undefined,
  b: LoginPublicKey | null | undefined
) {
  return Boolean(a && b && a.ed === b.ed && a.pq === b.pq)
}
