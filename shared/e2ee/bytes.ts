/**
 * Byte helpers shared by the browser and the server. Everything here is
 * environment-neutral: it only relies on `globalThis.crypto` (WebCrypto),
 * which both browsers and Node 20+ provide.
 */

export type Bytes = Uint8Array<ArrayBuffer>

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

export function utf8(text: string): Bytes {
  return encoder.encode(text) as Bytes
}

export function fromUtf8(bytes: Uint8Array): string {
  return decoder.decode(bytes)
}

export function randomBytes(length: number): Bytes {
  const out = new Uint8Array(length)
  globalThis.crypto.getRandomValues(out)
  return out
}

/** Copies into a fresh ArrayBuffer-backed array (what WebCrypto expects). */
export function copy(bytes: Uint8Array): Bytes {
  const out = new Uint8Array(bytes.length)
  out.set(bytes)
  return out
}

export function concat(...parts: Uint8Array[]): Bytes {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export function u32(value: number): Bytes {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError('u32 out of range')
  }
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, value)
  return out
}

/**
 * Length-prefixed encoding. Every value fed to a KDF, signature or AEAD
 * associated data goes through this, so two different field lists can
 * never serialize to the same bytes.
 */
export function lp(...parts: Uint8Array[]): Bytes {
  return concat(...parts.flatMap((part) => [u32(part.length), part]))
}

/** Constant-time comparison (for equal-length secrets and MACs). */
export function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

/** Best-effort wipe of secret material we no longer need. */
export function wipe(...arrays: (Uint8Array | null | undefined)[]) {
  for (const array of arrays) array?.fill(0)
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const B64_LOOKUP = new Map([...B64_ALPHABET].map((char, index) => [char, index]))

/** Unpadded base64url. */
export function toB64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    out += B64_ALPHABET[(n >> 18) & 63] + B64_ALPHABET[(n >> 12) & 63]
    if (i + 1 < bytes.length) out += B64_ALPHABET[(n >> 6) & 63]
    if (i + 2 < bytes.length) out += B64_ALPHABET[n & 63]
  }
  return out
}

export function fromB64(text: string): Bytes {
  if (text.length % 4 === 1) throw new Error('Invalid base64url')
  const out = new Uint8Array(Math.floor((text.length * 3) / 4))
  let bits = 0
  let buffer = 0
  let index = 0
  for (const char of text) {
    const value = B64_LOOKUP.get(char)
    if (value === undefined) throw new Error('Invalid base64url')
    buffer = (buffer << 6) | value
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[index++] = (buffer >> bits) & 0xff
    }
  }
  // Non-canonical encodings (stray low bits) are rejected.
  if ((buffer & ((1 << bits) - 1)) !== 0) throw new Error('Invalid base64url')
  return out
}

/** Decodes and checks the length in one go, for fixed-size keys. */
export function fromB64Len(text: string, length: number, what = 'value'): Bytes {
  const out = fromB64(text)
  if (out.length !== length) throw new Error(`Invalid ${what} length`)
  return out
}
