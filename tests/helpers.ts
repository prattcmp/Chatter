import { submit } from '#tests/api'
import * as OTPAuth from 'otpauth'
import config from '@adonisjs/core/services/config'
import type { ApiClient, ApiResponse } from '@japa/api-client'
import type { Group } from '@japa/runner/core'
import mail from '@adonisjs/mail/services/main'
import MagicLinkNotification from '#mails/magic_link_notification'
import TwoFactorService from '#services/two_factor_service'
import DailyBudget from '#services/daily_budget'
import PassService from '#services/pass_service'
import StorageGuard from '#services/storage_guard'
import AnonymousGatewayMiddleware from '#middleware/anonymous_gateway_middleware'
import type User from '#models/user'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import { sqlTime } from '#services/database'
import { randomBytes, toB64 } from '#shared/e2ee/bytes'
import { sha256Hash } from '#shared/e2ee/primitives'
import {
  LOGIN_KDF,
  type LoginKdf,
  type PasswordKeys,
  type PasswordPurpose,
  derivePasswordKeys,
  signChallenge,
} from '#shared/e2ee/password'

/* ------------------------------ Database reset ----------------------------- */

let tables: string[] | null = null
let passKey: Record<string, unknown> | null = null

/**
 * Empties every table, for `group.each.setup`. The runner migrates once at
 * startup. Lucid's `testUtils.db().truncate()` would also run two Ace
 * commands for every test, which made it slower than most tests.
 *
 * Unclaimed decoys are kept: each one takes a key generation to make, and
 * the server refills the pool in the background whenever one is claimed.
 * The key that signs passes is put back as it was made, for the same reason.
 */
export async function resetDatabase() {
  if (!tables) {
    const rows: { name: string }[] = await db
      .from('sqlite_master')
      .where('type', 'table')
      .whereNot('name', 'like', 'sqlite_%')
      .whereNot('name', 'like', 'adonis_schema%')
      .select('name')
    tables = rows.map((row) => row.name)
    await db.from('pass_keys').delete()
    await PassService.publicKey()
    passKey = await db.from('pass_keys').firstOrFail()
  }

  const [{ foreign_keys: foreignKeys }] = await db.rawQuery('PRAGMA foreign_keys')
  if (foreignKeys) await db.rawQuery('PRAGMA foreign_keys = OFF')
  try {
    await db.transaction(async (trx) => {
      for (const table of tables!) {
        const query = trx.from(table)
        if (table === 'e2ee_decoy_bundles') query.whereNotNull('email')
        await query.delete()
      }
      await trx.rawQuery('DELETE FROM sqlite_sequence')
      await trx.table('pass_keys').insert(passKey!)
    })
  } finally {
    if (foreignKeys) await db.rawQuery('PRAGMA foreign_keys = ON')
  }
  // In-memory limits (uploads, invite emails, requests a minute) start clean too.
  DailyBudget.resetAll()
  StorageGuard.recheck()
  // Every test calls from the same address, so the suite would otherwise share one count.
  AnonymousGatewayMiddleware.resetLimits()
}

/** Each test in `group` starts with an empty database and sign-in on. */
export function withSignIn(group: Group) {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
}

/** Keeps mail from going out, for `group.each.setup`. */
export function fakeMail() {
  mail.fake()
  return () => mail.restore()
}

/**
 * Temporarily overrides a config value. Returns a function that restores
 * the original, meant for Japa's `cleanup()`.
 */
export function overrideConfig(key: string, value: unknown) {
  const original = config.get(key)
  config.set(key, value)
  return () => config.set(key, original)
}

/**
 * Captures magic-link emails instead of logging or sending them.
 *
 * - `sent()` lists the captured notifications.
 * - `lastUrl()` returns the newest link.
 * - `restore()` undoes the fake (pass it to `cleanup()`).
 */
export function fakeMagicLinks() {
  const restoreLogging = overrideConfig('chatter.auth.logMagicLinks', false)
  const { mails } = mail.fake()

  const sent = () =>
    mails.sent((m) => m instanceof MagicLinkNotification) as MagicLinkNotification[]

  return {
    sent,
    /** Every captured mail, for other notices sent alongside. */
    mails,
    lastUrl() {
      const last = sent().at(-1)
      if (!last) throw new Error('No magic link was sent')
      return last.url
    },
    /** The path part of the newest link, for use with the API client. */
    lastPath() {
      return new URL(this.lastUrl()).pathname
    },
    restore() {
      mail.restore()
      restoreLogging()
    },
  }
}

/**
 * Asserts a response redirects to `path` without following it. (Japa's
 * `assertRedirectsTo` only inspects redirects that were followed.)
 */
export function assertRedirect(response: ApiResponse, path: string) {
  const status = response.status()
  if (status < 300 || status >= 400) {
    throw new Error(`Expected a redirect to ${path}, got status ${status}`)
  }
  const location = new URL(response.header('location') ?? '', 'http://localhost').pathname
  if (location !== path) {
    throw new Error(`Expected a redirect to ${path}, got ${location}`)
  }
}

/**
 * Asserts a JSON response from the app sends it on to `path` (the
 * X-Chatter-Next header that a redirect becomes for the app's fetches).
 */
export function assertNext(response: ApiResponse, path: string) {
  response.assertStatus(200)
  const next = response.header('x-chatter-next')
  if (next === undefined)
    throw new Error(`Expected the app to be sent to ${path}, got no next page`)
  const pathname = new URL(next, 'http://localhost').pathname
  if (pathname !== path) throw new Error(`Expected the app to be sent to ${path}, got ${pathname}`)
}

/**
 * The code an authenticator app would show for `secret`. `stepsAhead`
 * picks a later 30-second window, because a code that was already used
 * (for example to turn 2FA on) is rejected as a replay.
 */
export function totpCode(secret: string, stepsAhead = 0) {
  return new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate({
    timestamp: Date.now() + stepsAhead * 30_000,
  })
}

/**
 * Turns 2FA on for `user` the way the Security page does. Returns the
 * secret and the plaintext recovery codes.
 */
export async function enableTwoFactor(user: User) {
  const secret = TwoFactorService.newSecret()
  const recoveryCodes = await TwoFactorService.enable(user, secret, totpCode(secret))
  if (!recoveryCodes) throw new Error('Could not enable 2FA')
  return { secret, recoveryCodes }
}

/**
 * Redeems a magic link the way the "Continue" page does: a POST (with CSRF
 * token) to the link's path. Opening the link (GET) only shows that page.
 */
export function redeemMagicLink(client: ApiClient, path: string) {
  return submit(client, path)
}

/**
 * Session data for a user who confirmed it's them just now, so security
 * changes are allowed (see RecentlyConfirmedMiddleware).
 */
export function recentlyConfirmed(extra: Record<string, unknown> = {}) {
  return { 'auth.confirmed_at': Date.now(), ...extra }
}

/** Session data for a user who just signed in, and did nothing more. */
export function justSignedIn(extra: Record<string, unknown> = {}) {
  return recentlyConfirmed({ 'auth.confirmed_by': 'sign-in', ...extra })
}

/**
 * Session data for a user who just went through "confirm it's you" itself
 * (a password, code or emailed confirm link), which replacing a forgotten
 * password needs (see SessionVersionService.isExplicitlyConfirmed).
 */
export function explicitlyConfirmed(extra: Record<string, unknown> = {}) {
  return recentlyConfirmed({ 'auth.confirmed_by': 'check', ...extra })
}

/* ------------------------------ Password keys ------------------------------ */

export const TEST_PASSWORD = 'secret-password'

/**
 * Argon2id at the real parameters (LOGIN_KDF) takes ~0.4 s. The server only
 * sees public keys and signatures, so tests derive with tiny parameters;
 * tests/unit/password_keys.spec.ts checks the real ones.
 */
const TEST_KDF: LoginKdf = { m: 256, t: 1, p: 1 }
let kdf = TEST_KDF
const derived = new Map<string, Promise<PasswordKeys>>()

/**
 * Browser tests type passwords into the real page, which derives at the
 * real parameters, so keys made for them must match. Returns the undo.
 */
export function deriveLikeTheBrowser() {
  kdf = LOGIN_KDF
  return () => {
    kdf = TEST_KDF
  }
}

/** The keys the browser derives from `password` for a password id (an email, or `tel:+1…`). */
export function passwordKeys(passwordId: string, password = TEST_PASSWORD) {
  const key = `${kdf.m}\u0000${passwordId}\u0000${password}`
  if (!derived.has(key)) derived.set(key, derivePasswordKeys(password, passwordId, kdf))
  return derived.get(key)!
}

/** Gives `user` a password, as setting one in the browser would. */
export async function givePassword(user: User, password = TEST_PASSWORD) {
  const { publicKey } = await passwordKeys(user.passwordId, password)
  user.loginEdPub = publicKey.ed
  user.loginPqPub = publicKey.pq
  await user.save()
  return user
}

/**
 * A nonce as the server would have issued for `purpose` when rendering the
 * page (recorded in the database), as session data to send with the request.
 */
export async function challenge(purpose: PasswordPurpose, options: { expired?: boolean } = {}) {
  const nonce = randomBytes(32)
  const expiresAt = Date.now() + (options.expired ? -1000 : 60_000)
  await db.table('password_challenges').insert({
    nonce_hash: toB64(sha256Hash(nonce)),
    purpose,
    expires_at: sqlTime(DateTime.fromMillis(expiresAt)),
  })
  return {
    nonce,
    session: { [`auth.challenge.${purpose}`]: { nonce: toB64(nonce), expiresAt } },
  }
}

/** What the browser sends for a password check: a signature over a fresh nonce. */
export async function passwordProof(
  email: string,
  password: string,
  purpose: PasswordPurpose,
  options: { expired?: boolean } = {}
) {
  const { nonce, session } = await challenge(purpose, options)
  const keys = await passwordKeys(email, password)
  return { session, keys, signature: signChallenge(keys.signer, purpose, email, nonce) }
}

/** What the browser sends to set a password: the new public key and proof. */
export async function newPasswordProof(email: string, password: string) {
  const { session, keys, signature } = await passwordProof(email, password, 'set')
  return { session, keys, newKey: keys.publicKey, proof: signature }
}

/** Whether `user`'s stored login key is the one derived from `password`. */
export async function passwordIs(user: User, password: string) {
  await user.refresh()
  const { publicKey } = await passwordKeys(user.passwordId, password)
  return user.loginEdPub === publicKey.ed && user.loginPqPub === publicKey.pq
}

/**
 * The body (and session nonces) the Security page sends to change the
 * password: a signature by the current password and the new key with proof.
 * Without `current`, it sets a first password.
 */
export async function changePasswordRequest(
  email: string,
  current: string | null,
  next: string,
  extra: Record<string, unknown> = {}
) {
  const fresh = await newPasswordProof(email, next)
  const body: Record<string, unknown> = { newKey: fresh.newKey, proof: fresh.proof, ...extra }
  let session = fresh.session
  if (current !== null) {
    const proof = await passwordProof(email, current, 'change')
    body.currentSignature = proof.signature
    session = { ...session, ...proof.session }
  }
  return { session, body, keys: fresh.keys }
}
