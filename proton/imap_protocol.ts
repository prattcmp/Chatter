/**
 * IMAP4rev1 syntax (RFC 3501): reading commands (with literals) into
 * tokens, writing values back, sequence sets, dates and the modified UTF-7
 * of mailbox names.
 */
import { type ImapValue, nil } from './mime.js'

/* --------------------------------- Tokens --------------------------------- */

export type Token =
  | { t: 'atom'; v: string }
  | { t: 'string'; v: string }
  | { t: 'literal'; v: Buffer }
  | { t: 'list'; v: Token[] }

/** Marks where a literal was in a command's text: \0<index>\0. */
export const literalMarker = (index: number) => `\u0000${index}\u0000`

export class ParseError extends Error {}

/** Splits a command's text (literals already replaced by markers) into tokens. */
export function tokenize(input: string, literals: Buffer[]) {
  const source = input
  let pos = 0
  const parseList = (closing: string | null): Token[] => {
    const out: Token[] = []
    while (pos < source.length) {
      const ch = source[pos]
      if (ch === ' ') {
        pos++
        continue
      }
      if (closing && ch === closing) {
        pos++
        return out
      }
      if (ch === '(') {
        pos++
        out.push({ t: 'list', v: parseList(')') })
        continue
      }
      if (ch === '"') {
        pos++
        let value = ''
        while (pos < source.length && source[pos] !== '"') {
          if (source[pos] === '\\') pos++
          value += source[pos++]
        }
        if (source[pos] !== '"') throw new ParseError('Unterminated quoted string')
        pos++
        out.push({ t: 'string', v: value })
        continue
      }
      if (ch === '\u0000') {
        const end = source.indexOf('\u0000', pos + 1)
        out.push({ t: 'literal', v: literals[Number(source.slice(pos + 1, end))] })
        pos = end + 1
        continue
      }
      // An atom; brackets (BODY[HEADER.FIELDS (A B)]) may hold spaces and parens.
      let value = ''
      let depth = 0
      while (pos < source.length) {
        const c = source[pos]
        if (depth === 0 && (c === ' ' || c === '(' || c === ')' || c === '\u0000')) break
        if (c === '[') depth++
        if (c === ']') depth--
        value += c
        pos++
      }
      out.push({ t: 'atom', v: value })
    }
    if (closing) throw new ParseError('Unterminated list')
    return out
  }
  return parseList(null)
}

/** A token's text (atom, quoted string or literal). */
export function text(token: Token | undefined) {
  if (!token) throw new ParseError('Missing argument')
  if (token.t === 'list') throw new ParseError('Expected a string')
  return token.t === 'literal' ? token.v.toString('utf8') : token.v
}

/* --------------------------------- Writing -------------------------------- */

// eslint-disable-next-line no-control-regex
const SAFE_QUOTED = /^[^\r\n\u0000"\\\u0080-￿]*$/

/** One IMAP value as bytes: atoms aren't produced here, strings are quoted or literal. */
export function encode(value: ImapValue, atoms = false): Buffer {
  if (value === nil) return Buffer.from('NIL')
  if (typeof value === 'number') return Buffer.from(String(value))
  if (Buffer.isBuffer(value)) return Buffer.concat([Buffer.from(`{${value.length}}\r\n`), value])
  if (Array.isArray(value)) {
    const parts: Buffer[] = [Buffer.from('(')]
    value.forEach((item, index) => {
      if (index) parts.push(Buffer.from(' '))
      parts.push(encode(item, atoms))
    })
    parts.push(Buffer.from(')'))
    return Buffer.concat(parts)
  }
  if (atoms && /^\\?[A-Za-z0-9$._-]+$/.test(value)) return Buffer.from(value)
  if (SAFE_QUOTED.test(value) && value.length < 1000) {
    return Buffer.from(`"${value}"`)
  }
  const bytes = Buffer.from(value, 'utf8')
  return Buffer.concat([Buffer.from(`{${bytes.length}}\r\n`), bytes])
}

export function quote(value: string) {
  return encode(value).toString('utf8')
}

/* ------------------------------ Sequence sets ----------------------------- */

/** Whether `n` is in a sequence set like "1:4,7,9:*", where * is `max`. */
export function parseSequenceSet(set: string, max: number) {
  const ranges = set.split(',').map((piece) => {
    const [a, b = a] = piece.split(':')
    const value = (s: string) => {
      if (s === '*') return max
      if (!/^\d+$/.test(s)) throw new ParseError(`Bad sequence set ${set}`)
      return Number(s)
    }
    const x = value(a)
    const y = value(b)
    return [Math.min(x, y), Math.max(x, y)] as const
  })
  return (n: number) => ranges.some(([lo, hi]) => n >= lo && n <= hi)
}

/** A sequence set from numbers (COPYUID, APPENDUID). */
export function formatSequenceSet(numbers: number[]) {
  const out: string[] = []
  for (let i = 0; i < numbers.length; i++) {
    let j = i
    while (j + 1 < numbers.length && numbers[j + 1] === numbers[j] + 1) j++
    out.push(i === j ? String(numbers[i]) : `${numbers[i]}:${numbers[j]}`)
    i = j
  }
  return out.join(',')
}

/* ---------------------------------- Dates --------------------------------- */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** INTERNALDATE: "25-Dec-2026 09:05:00 +0000". */
export function internalDate(seconds: number) {
  const d = new Date(seconds * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getUTCDate())}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +0000`
}

/** A SEARCH date ("1-Feb-2026") as the start of that day, UTC seconds. */
export function searchDate(value: string) {
  const match = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(value)
  const month = match ? MONTHS.findIndex((m) => m.toLowerCase() === match[2].toLowerCase()) : -1
  if (!match || month < 0) throw new ParseError(`Bad date ${value}`)
  return Date.UTC(Number(match[3]), month, Number(match[1])) / 1000
}

/* ------------------------- Modified UTF-7 (RFC 3501) ---------------------- */

export function encodeMailboxName(name: string) {
  return name.replace(/&/g, '&-').replace(/[^\x20-\x7e]+/g, (run) => {
    const utf16 = Buffer.alloc(run.length * 2)
    for (let i = 0; i < run.length; i++) utf16.writeUInt16BE(run.charCodeAt(i), i * 2)
    return `&${utf16.toString('base64').replace(/=+$/, '').replace(/\//g, ',')}-`
  })
}

export function decodeMailboxName(name: string) {
  return name.replace(/&([^-]*)-/g, (_, chunk: string) => {
    if (!chunk) return '&'
    const bytes = Buffer.from(chunk.replace(/,/g, '/'), 'base64')
    let out = ''
    for (let i = 0; i + 1 < bytes.length; i += 2) out += String.fromCharCode(bytes.readUInt16BE(i))
    return out
  })
}

/** LIST patterns: * matches anything, % anything but the delimiter. */
export function listMatcher(pattern: string) {
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/%/g, '[^/]*')
  const regex = new RegExp(`^${escaped}$`, 'i')
  return (name: string) => regex.test(name)
}
