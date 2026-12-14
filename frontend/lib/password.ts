/**
 * Browser side of password sign-in (see shared/e2ee/password.ts). The typed
 * password never leaves this file: requests carry a signature over a
 * single-use server nonce, or a new public key plus proof of its private half.
 */
import { type Bytes, fromB64, randomBytes, toB64 } from '@shared/e2ee/bytes'
import { unwrapAmk, wrapAmk } from '@shared/e2ee/backup'
import {
  MIN_PASSWORD_LENGTH,
  type PasswordKeys,
  type PasswordPurpose,
  derivePasswordKeys,
  normalizePasswordId,
  passwordProblem,
  signChallenge,
} from '@shared/e2ee/password'
import { api } from '~/lib/http'
import type { UnlockMethod } from './e2ee/client'

export { MIN_PASSWORD_LENGTH, passwordProblem }

export type Challenge = { nonce: string }

/**
 * `passwordId` is the account's password id (its email, or `tel:` and its
 * number for a phone-only account), the salt the password is stretched with.
 */
export async function signFor(
  password: string,
  passwordId: string,
  challenge: Challenge,
  purpose: PasswordPurpose
) {
  const keys = await derivePasswordKeys(password, passwordId)
  return {
    keys,
    signature: signChallenge(keys.signer, purpose, passwordId, fromB64(challenge.nonce)),
  }
}

/** A new login key and proof (a signature over the 'set' nonce). */
export async function newKeyFor(password: string, passwordId: string, setChallenge: Challenge) {
  const { keys, signature } = await signFor(password, passwordId, setChallenge, 'set')
  return { keys, newKey: keys.publicKey, proof: signature }
}

/* -------------------------- Unlock after sign-in -------------------------- */

/**
 * The unlock value from the last successful password sign-in or change, so
 * the encryption gate can unlock (or offer the password at setup) without
 * asking again. Memory only, and only for a few minutes: Inertia keeps the
 * page's JavaScript alive across navigation, a reload drops it.
 */
let pending: { passwordId: string; unlock: Bytes; at: number } | null = null
const PENDING_MS = 10 * 60_000

export function rememberUnlock(passwordId: string, keys: PasswordKeys) {
  forgetUnlock()
  pending = { passwordId: normalizePasswordId(passwordId), unlock: keys.unlock, at: Date.now() }
}

export function pendingUnlock(passwordId: string): Bytes | null {
  if (!pending || Date.now() - pending.at > PENDING_MS) return forgetUnlock()
  return pending.passwordId === normalizePasswordId(passwordId) ? pending.unlock : null
}

export function forgetUnlock() {
  pending?.unlock.fill(0)
  pending = null
  return null
}

/* ---------------------- Password-wrapped master key ---------------------- */

type IdentityResponse = { identity: unknown; unlockMethods?: UnlockMethod[] }

/**
 * On a password change: re-wraps the encryption master key from the old
 * password's unlock value to the new one. Returns null when there's nothing
 * to carry over (no password unlock method, or it doesn't open).
 */
export async function rewrapForNewPassword(
  userId: number,
  oldUnlock: Bytes,
  newUnlock: Bytes
): Promise<Omit<UnlockMethod, 'id'> | null> {
  let state: IdentityResponse
  try {
    state = await api<IdentityResponse>('GET', '/e2ee/identity')
  } catch {
    return null
  }
  const id = String(userId)
  for (const method of state.unlockMethods ?? []) {
    if (method.kind !== 'password') continue
    try {
      const amk = await unwrapAmk(
        id,
        'password',
        oldUnlock,
        fromB64(method.salt),
        method.wrappedAmk
      )
      const rewrapped = await passwordUnlockMethod(userId, amk, newUnlock)
      amk.fill(0)
      return rewrapped
    } catch {
      // Try the next one.
    }
  }
  return null
}

export async function passwordUnlockMethod(
  userId: number,
  amk: Bytes,
  unlock: Bytes
): Promise<Omit<UnlockMethod, 'id'>> {
  const salt = randomBytes(16)
  return {
    kind: 'password',
    credentialId: null,
    salt: toB64(salt),
    kdfParams: {},
    wrappedAmk: await wrapAmk(amk, String(userId), 'password', unlock, salt),
    label: 'Account password',
  }
}
