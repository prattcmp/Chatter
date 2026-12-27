/**
 * The parts of a browser that the shared code expects and JavaScriptCore
 * doesn't have on its own: UTF-8, random numbers and AES-GCM. Only as much of
 * each as the mail engine uses. Imported before anything else (main.ts).
 */
import { native } from './native.js'

class Utf8Encoder {
  readonly encoding = 'utf-8'

  encode(text = '') {
    const out = new Uint8Array(text.length * 3)
    let at = 0
    for (let i = 0; i < text.length; i++) {
      let code = text.charCodeAt(i)
      if (code >= 0xd800 && code < 0xe000) {
        const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0
        if (code < 0xdc00 && next >= 0xdc00 && next < 0xe000) {
          code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
          i++
        } else code = 0xfffd
      }
      if (code < 0x80) out[at++] = code
      else if (code < 0x800) {
        out[at++] = 0xc0 | (code >> 6)
        out[at++] = 0x80 | (code & 63)
      } else if (code < 0x10000) {
        out[at++] = 0xe0 | (code >> 12)
        out[at++] = 0x80 | ((code >> 6) & 63)
        out[at++] = 0x80 | (code & 63)
      } else {
        out[at++] = 0xf0 | (code >> 18)
        out[at++] = 0x80 | ((code >> 12) & 63)
        out[at++] = 0x80 | ((code >> 6) & 63)
        out[at++] = 0x80 | (code & 63)
      }
    }
    return out.slice(0, at)
  }
}

const LONG = 2000

/** UTF-8 only: other character sets go through the host. */
class Utf8Decoder {
  readonly encoding = 'utf-8'
  private fatal: boolean

  constructor(label = 'utf-8', options: { fatal?: boolean } = {}) {
    if (!/^utf-?8$/i.test(label)) throw new RangeError(`Unknown encoding: ${label}`)
    this.fatal = options.fatal ?? false
  }

  decode(input: Uint8Array | ArrayBuffer = new Uint8Array()) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
    let at = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0
    if (bytes.length > LONG) {
      // Swift is much faster at it. What it had to mend is looked at again here.
      const text = native.decode(bytes.slice(at), 'utf-8')
      if (text !== null && !text.includes('\ufffd')) return text
    }
    let out = ''
    let codes: number[] = []
    while (at < bytes.length) {
      const [code, length] = character(bytes, at)
      if (code < 0) {
        if (this.fatal) throw new TypeError('Not valid UTF-8')
        codes.push(0xfffd)
      } else if (code < 0x10000) codes.push(code)
      else codes.push(0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 0x3ff))
      at += length
      if (codes.length > 8000) {
        out += String.fromCharCode(...codes)
        codes = []
      }
    }
    return out + String.fromCharCode(...codes)
  }
}

/**
 * The character at a place and how many bytes it takes. -1 for one that isn't
 * valid, with as many bytes as could still have been (as browsers count them).
 */
function character(bytes: Uint8Array, at: number): [code: number, length: number] {
  const first = bytes[at]
  if (first < 0x80) return [first, 1]
  const more =
    first >= 0xc2 && first < 0xe0
      ? 1
      : first >> 4 === 0xe
        ? 2
        : first >= 0xf0 && first < 0xf5
          ? 3
          : 0
  if (!more) return [-1, 1]
  let code = first & (0x3f >> more)
  // No overlong forms, halves of pairs, or codes past the last one.
  let low = first === 0xe0 ? 0xa0 : first === 0xf0 ? 0x90 : 0x80
  let high = first === 0xed ? 0x9f : first === 0xf4 ? 0x8f : 0xbf
  for (let i = 1; i <= more; i++) {
    const byte = bytes[at + i]
    if (byte === undefined || byte < low || byte > high) return [-1, i]
    code = (code << 6) | (byte & 63)
    low = 0x80
    high = 0xbf
  }
  return [code, more + 1]
}

/** Swift takes an array's buffer from its start: a view into a larger one is copied out. */
export const whole = (bytes: Uint8Array) =>
  bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice()

type AesGcm = { iv: Uint8Array; additionalData: Uint8Array }

/** WebCrypto, as far as sealing and opening the vault's pieces goes. */
const subtle = {
  async importKey(_format: 'raw', key: Uint8Array) {
    return whole(key)
  },
  async encrypt({ iv, additionalData }: AesGcm, key: Uint8Array, plaintext: Uint8Array) {
    return native.seal(key, whole(iv), whole(plaintext), whole(additionalData))
  },
  async decrypt({ iv, additionalData }: AesGcm, key: Uint8Array, sealed: Uint8Array) {
    const opened = native.open(key, whole(iv), whole(sealed), whole(additionalData))
    if (!opened) throw new Error('Not what was sealed')
    return opened
  },
}

const crypto = {
  getRandomValues<T extends Uint8Array>(into: T) {
    into.set(native.random(into.length))
    return into
  },
  subtle,
}

Object.assign(globalThis, { TextEncoder: Utf8Encoder, TextDecoder: Utf8Decoder, crypto })
