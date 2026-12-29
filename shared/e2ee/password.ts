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
 * is made (users.password_id), so changing the email or number leaves the
 * password as it was: whoever signs in with another one also types the one
 * they signed up with (shared/password_id.ts). KDF parameters are a constant
 * for the same reason: per-user parameters would differ between real and
 * unknown accounts.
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

/**
 * Passwords people pick most often, at least 8 characters long. Anyone
 * holding a copy of the database tries these first, offline.
 */
const COMMON_PASSWORDS = new Set([
  ...'password password1 password12 password123 passw0rd p@ssw0rd p@ssword 12345678 123456789'.split(
    ' '
  ),
  ...'1234567890 0123456789 87654321 11111111 00000000 12341234 12121212 123123123 11223344'.split(
    ' '
  ),
  ...'qwertyui qwertyuiop qwerty12 qwerty123 qwerty1234 asdfghjk asdfghjkl zxcvbnm1 1q2w3e4r'.split(
    ' '
  ),
  ...'1q2w3e4r5t 1qaz2wsx zaq12wsx qazwsxedc 123qweasd qweasdzxc abc12345 abcd1234 aa123456'.split(
    ' '
  ),
  ...'iloveyou iloveyou1 sunshine princess football baseball welcome1 welcome123 letmein1'.split(
    ' '
  ),
  ...'trustno1 superman starwars whatever changeme computer internet jennifer michael1'.split(' '),
  ...'dragon12 monkey12 master12 shadow12 secret12 admin123 administrator charlie1 freedom1'.split(
    ' '
  ),
  ...'hello123 mustang1 liverpool chelsea1 arsenal1 babygirl lovely12 google123 samsung1'.split(
    ' '
  ),
  ...'chatter1 chatter123 tochatter'.split(' '),
])

/**
 * Why a new password is too easy to guess, or null if it's fine. Only the
 * browser ever sees the password, so this is the only place to check it:
 * a weak one lets anyone with a copy of the database guess their way into
 * the account's encrypted history offline (see derivePasswordKeys).
 */
export function passwordProblem(password: string, passwordId?: string): string | null {
  const plain = password.normalize('NFKC')
  const length = [...plain].length
  if (length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`
  const lower = plain.toLowerCase()
  const core = lower.replace(/[\d!.?]+$/u, '')
  if (COMMON_PASSWORDS.has(lower) || (core.length >= 6 && COMMON_PASSWORDS.has(core))) {
    return 'That password is one of the most common. Pick another.'
  }
  if (passwordId) {
    const id = displayPasswordId(normalizePasswordId(passwordId))
    const email = id.includes('@')
    // The part before the @, or the last 7 digits of the number.
    const own = email ? id.split('@')[0] : id.replace(/\D/g, '').slice(-7)
    const among = email ? lower : lower.replace(/\D/g, '')
    if (own.length >= 4 && among.includes(own)) {
      return "Don't use your email address or phone number in your password."
    }
  }
  if (new Set(lower).size < 4) return 'Use more different characters.'
  const codes = [...lower].map((c) => c.codePointAt(0)!)
  const steps = new Set(codes.slice(1).map((c, i) => c - codes[i]))
  if (steps.size === 1 && [...steps].every((step) => Math.abs(step) <= 1)) {
    return 'Avoid runs like abcdefgh or 12345678.'
  }
  const kinds = [/\p{Ll}/u, /\p{Lu}/u, /\p{N}/u, /[^\p{L}\p{N}]/u].filter((kind) =>
    kind.test(plain)
  ).length
  if (length < 12 && kinds < 3) {
    return 'Use 12 or more characters, or mix letters, numbers and symbols.'
  }
  return null
}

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

/** Which of the two a password id is. */
export function passwordIdKind(id: string): 'email' | 'phone' {
  return id.startsWith(TEL) ? 'phone' : 'email'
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
