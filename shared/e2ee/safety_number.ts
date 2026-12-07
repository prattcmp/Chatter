/**
 * Safety numbers, in the style of Signal's: each side's identity is hashed
 * 5200 times with SHA-512, the first 30 bytes become six 5-digit groups, and
 * the two 30-digit halves are sorted so both people see the same 60 digits.
 * Matching numbers mean neither identity was swapped by the server.
 */
import { concat, utf8 } from './bytes.js'
import { type PublicIdentity, identityBytes } from './keys.js'
import { sha512Hash } from './primitives.js'

const ITERATIONS = 5200
const VERSION = new Uint8Array([0, 1])

function fingerprint(identity: PublicIdentity) {
  const key = identityBytes(identity)
  let hash = sha512Hash(concat(VERSION, key, utf8('Chatter-v1/safety-number')))
  for (let i = 1; i < ITERATIONS; i++) hash = sha512Hash(concat(hash, key))

  let digits = ''
  for (let chunk = 0; chunk < 6; chunk++) {
    let value = 0
    for (let i = 0; i < 5; i++) value = value * 256 + hash[chunk * 5 + i]
    digits += String(value % 100000).padStart(5, '0')
  }
  return digits
}

/** 60 digits; identical for both participants. */
export function safetyNumber(a: PublicIdentity, b: PublicIdentity) {
  return [fingerprint(a), fingerprint(b)].sort().join('')
}

/** Twelve groups of five, for display. */
export function formatSafetyNumber(number: string) {
  return number.match(/.{5}/g)!
}
