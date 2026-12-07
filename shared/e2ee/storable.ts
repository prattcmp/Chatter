/**
 * JSON encoding that round-trips Uint8Arrays (as {"$b": base64url}), for
 * ratchet state and other key material that is stored encrypted.
 */
import { fromB64, toB64 } from './bytes.js'

export function toStorable(value: unknown): string {
  return JSON.stringify(value, (_key, v) => (v instanceof Uint8Array ? { $b: toB64(v) } : v))
}

export function fromStorable<T>(json: string): T {
  return JSON.parse(json, (_key, v) =>
    v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    typeof v.$b === 'string' &&
    Object.keys(v).length === 1
      ? fromB64(v.$b)
      : v
  ) as T
}
