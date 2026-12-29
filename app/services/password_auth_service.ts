import type { HttpContext } from '@adonisjs/core/http'
import { errors as authErrors } from '@adonisjs/auth'
import db from '@adonisjs/lucid/services/db'
import { sqlTime, transact } from '#services/database'
import { DateTime } from 'luxon'
import type User from '#models/user'
import { fromB64Len, randomBytes, toB64 } from '#shared/e2ee/bytes'
import type { HybridSig } from '#shared/e2ee/hybrid_sig'
import {
  type LoginPublicKey,
  NONCE_LEN,
  type PasswordPurpose,
  decodeLoginKey,
  verifyChallenge,
} from '#shared/e2ee/password'
import { Ed25519, MLDSA87, sha256Hash } from '#shared/e2ee/primitives'

/** Session key prefix for the outstanding nonce of each purpose. */
const KEY_PREFIX = 'auth.challenge.'
export const CHALLENGE_KEYS = (['login', 'confirm', 'change', 'set'] as const).map(
  (purpose) => `${KEY_PREFIX}${purpose}`
)

/** Long enough to type a password and run Argon2id on a slow phone. */
const CHALLENGE_TTL_MS = 5 * 60_000

type Stored = { nonce: string; expiresAt: number }

/**
 * Verifies passwords without ever receiving them.
 *
 * Every page with a password field gets a fresh 32-byte nonce (stored in the
 * session, one per purpose). The browser derives the user's login key pair
 * from the password and signs (purpose, email, nonce); the server checks the
 * signature against the stored public key. The nonce is used up before the
 * check, so each one works at most once: a captured or logged request can't
 * be replayed, and a signature for one purpose can't be used for another.
 *
 * Single use is enforced in the database (`password_challenges`), not just
 * the session: with the cookie session store, a client could otherwise send
 * an old cookie back to bring a spent nonce back to life.
 */
export default class PasswordAuthService {
  /**
   * Stands in for a missing key, so an unknown email or a passwordless
   * account costs the same verification work as a real one.
   */
  private static dummy = {
    ed: Ed25519.generate().publicKey,
    pq: MLDSA87.generate().publicKey,
  }

  private static hashOf(nonce: Uint8Array) {
    return toB64(sha256Hash(nonce))
  }

  /** Issues a new nonce for `purpose`, replacing this session's earlier one. */
  static async issue(session: HttpContext['session'], purpose: PasswordPurpose) {
    const nonce = randomBytes(NONCE_LEN)
    const expiresAt = Date.now() + CHALLENGE_TTL_MS
    const previous = session.get(KEY_PREFIX + purpose) as Stored | undefined
    const now = sqlTime(DateTime.now())

    await transact(async (trx) => {
      await trx.from('password_challenges').where('expires_at', '<', now).delete()
      const old = this.decode(previous)
      if (old) await trx.from('password_challenges').where('nonce_hash', this.hashOf(old)).delete()
      await trx.table('password_challenges').insert({
        nonce_hash: this.hashOf(nonce),
        purpose,
        expires_at: sqlTime(DateTime.fromMillis(expiresAt)),
      })
    })
    session.put(KEY_PREFIX + purpose, { nonce: toB64(nonce), expiresAt })
    return { nonce: toB64(nonce) }
  }

  private static decode(stored: Stored | undefined) {
    if (!stored || typeof stored.nonce !== 'string') return null
    try {
      return fromB64Len(stored.nonce, NONCE_LEN, 'nonce')
    } catch {
      return null
    }
  }

  /**
   * Uses up this session's nonce for `purpose`: removed from the session and
   * deleted from the database. Returns it only if it was still outstanding.
   */
  private static async take(session: HttpContext['session'], purpose: PasswordPurpose) {
    const stored = session.pull(KEY_PREFIX + purpose) as Stored | undefined
    const nonce = this.decode(stored)
    if (!nonce) return null
    const deleted = await db
      .from('password_challenges')
      .where('nonce_hash', this.hashOf(nonce))
      .where('purpose', purpose)
      .where('expires_at', '>', sqlTime(DateTime.now()))
      .delete()
    return Number(deleted) === 1 ? nonce : null
  }

  /**
   * Whether `sig` proves knowledge of `user`'s password for `purpose`. Does
   * the same work whether or not the user exists or has a password.
   */
  static async check(
    session: HttpContext['session'],
    purpose: PasswordPurpose,
    passwordId: string,
    key: LoginPublicKey | null,
    sig: HybridSig | undefined
  ) {
    const nonce = await this.take(session, purpose)
    const decoded = decodeLoginKey(key)
    const ok = verifyChallenge(
      decoded ?? this.dummy,
      purpose,
      passwordId,
      nonce ?? new Uint8Array(NONCE_LEN),
      sig
    )
    return ok && nonce !== null && decoded !== null
  }

  /**
   * Like `check`, but throws the same error as a wrong password.
   * `passwordId` is the account's own (for an unknown account, what was typed:
   * the work is the same). The browser signs over the one it salted with, so
   * only the email or number the account signed up with matches.
   */
  static async verify(
    session: HttpContext['session'],
    purpose: PasswordPurpose,
    passwordId: string,
    user: User | null,
    sig: HybridSig | undefined
  ): Promise<User> {
    if (!user || !(await this.check(session, purpose, passwordId, user.loginPublicKey, sig))) {
      // Unknown account: still do the same work before failing.
      if (!user) await this.check(session, purpose, passwordId, null, sig)
      throw new authErrors.E_INVALID_CREDENTIALS('Invalid user credentials')
    }
    return user
  }

  /**
   * Checks a new login key: well formed, and the browser holds its private
   * half (it signed the 'set' nonce). Returns false otherwise.
   */
  static async checkNewKey(
    session: HttpContext['session'],
    passwordId: string,
    key: LoginPublicKey,
    proof: HybridSig
  ) {
    return this.check(session, 'set', passwordId, key, proof)
  }

  static setKey(user: User, key: LoginPublicKey | null) {
    user.loginEdPub = key?.ed ?? null
    user.loginPqPub = key?.pq ?? null
  }
}
