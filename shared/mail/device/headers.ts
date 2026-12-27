/** Reading a message's headers: folding, encoded words, addresses and parameters. */
import type { Address } from '../addresses.js'
import { type Host, ascii, fromBase64, latin1 } from './host.js'

type Decoder = Pick<Host, 'decode'>

/** A header's lines, by lower-case name, in order. Values are raw (one character per byte). */
export type Headers = Map<string, string[]>

export function readHeaders(text: string): Headers {
  const headers: Headers = new Map()
  // A line that starts with a space goes on from the one before.
  for (const line of text.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const name = line.slice(0, colon).trim().toLowerCase()
    const values = headers.get(name) ?? []
    values.push(line.slice(colon + 1).trim())
    headers.set(name, values)
  }
  return headers
}

/** Bytes beyond ASCII in a header: UTF-8 today, Latin-1 in older mail. */
function plain(text: string, host: Decoder) {
  if (!/[\x80-\xff]/.test(text)) return text
  const bytes = ascii(text)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return host.decode(bytes, 'windows-1252')
  }
}

const WORD = /=\?([^?\s*]+)(?:\*[^?\s]*)?\?([bq])\?([^?]*)\?=/gi

/** Text as written: encoded words (RFC 2047) and all. */
export function headerText(raw: string, host: Decoder) {
  // Spaces between two encoded words aren't part of the text.
  const joined = raw.replace(/(\?=)\s+(?==\?[^?\s]+\?[bq]\?)/gi, '$1')
  let out = ''
  let last = 0
  // Letters may be split between words in the same character set, so those are put together first.
  let run: { charset: string; bytes: string; end: number } | null = null
  const flush = () => {
    if (run) out += host.decode(ascii(run.bytes), run.charset)
    run = null
  }
  for (const match of joined.matchAll(WORD)) {
    const [all, name, encoding, text] = match
    const charset = name.toLowerCase()
    const bytes = encoding.toLowerCase() === 'b' ? latin1(fromBase64(ascii(text))) : unquote(text)
    const open = run as { charset: string; bytes: string; end: number } | null
    if (open && open.charset === charset && open.end === match.index) {
      open.bytes += bytes
      open.end = match.index + all.length
    } else {
      flush()
      out += plain(joined.slice(last, match.index), host)
      run = { charset, bytes, end: match.index + all.length }
    }
    last = match.index + all.length
  }
  flush()
  return out + plain(joined.slice(last), host)
}

const unquote = (text: string) =>
  text
    .replace(/_/g, ' ')
    .replace(/=([0-9a-f]{2})/gi, (_all, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16))
    )

/* -------------------------------- Addresses ------------------------------- */

/** The people in an address header, groups opened up. Ones without an address are left out. */
export function headerAddresses(raw: string | undefined, host: Decoder): Address[] {
  if (!raw) return []
  const found: Address[] = []
  let name = ''
  let angled: string | null = null
  let comment = ''
  let quoted = false
  const done = () => {
    const bare = name.trim()
    const address = (angled ?? bare).replace(/\s+/g, '')
    if (/^[^@]+@[^@]+$/.test(address)) {
      const label = angled === null ? comment : bare || comment
      found.push({
        name: headerText(label.trim(), host).trim(),
        address: plain(address, host).toLowerCase(),
      })
    }
    name = ''
    angled = null
    comment = ''
    quoted = false
  }
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i]
    if (char === '"') {
      quoted = true
      for (i++; i < raw.length && raw[i] !== '"'; i++) {
        if (raw[i] === '\\') i++
        name += raw[i] ?? ''
      }
    } else if (char === '(') {
      let depth = 1
      for (i++; i < raw.length && depth; i++) {
        if (raw[i] === '\\') comment += raw[++i] ?? ''
        else if (raw[i] === '(') depth++
        else if (raw[i] === ')') depth--
        if (depth && raw[i] !== '\\') comment += raw[i]
      }
      i--
    } else if (char === '<') {
      const end = raw.indexOf('>', i)
      angled = raw.slice(i + 1, end < 0 ? raw.length : end)
      // A route in front (<@relay:me@example.com>) is from long ago.
      angled = angled.replace(/^@[^:]*:/, '')
      i = end < 0 ? raw.length : end
    } else if (char === ',' || char === ';') done()
    else if (char === ':' && !quoted) {
      // "Team: ada@example.com, bob@example.com;" names a group.
      name = ''
    } else name += char
  }
  done()
  return found
}

/* -------------------------------- Parameters ------------------------------ */

export type Field = { value: string; params: Map<string, string> }

/** "text/plain; charset=utf-8", with parameters that are split or encoded (RFC 2231) put together. */
export function readField(raw: string | undefined, host: Decoder): Field {
  const params = new Map<string, string>()
  const text = raw ?? ''
  const first = text.indexOf(';')
  const value = (first < 0 ? text : text.slice(0, first)).trim().toLowerCase()
  if (first < 0) return { value, params }

  const split = new Map<string, { index: number; encoded: boolean; text: string }[]>()
  const param = /;\s*([^=;\s]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))/g
  for (const [, key, quoted, bare] of text.slice(first).matchAll(param)) {
    const content = quoted === undefined ? bare.trim() : quoted.replace(/\\(.)/g, '$1')
    const name = key.toLowerCase()
    const parts = /^([^*]+)(?:\*(\d+))?(\*)?$/.exec(name)
    if (parts && (parts[2] !== undefined || parts[3])) {
      const list = split.get(parts[1]) ?? []
      list.push({ index: Number(parts[2] ?? 0), encoded: Boolean(parts[3]), text: content })
      split.set(parts[1], list)
    } else if (!params.has(name)) params.set(name, headerText(content, host))
  }
  for (const [name, list] of split) {
    list.sort((a, b) => a.index - b.index)
    let charset = ''
    let bytes = ''
    for (const [i, part] of list.entries()) {
      let piece = part.text
      if (i === 0 && part.encoded) {
        const [, set, rest] = /^([^']*)'[^']*'(.*)$/s.exec(piece) ?? [null, '', piece]
        charset = set
        piece = rest
      }
      bytes += part.encoded
        ? piece.replace(/%([0-9a-f]{2})/gi, (_all, hex) =>
            String.fromCharCode(Number.parseInt(hex, 16))
          )
        : piece
    }
    params.set(name, charset ? host.decode(ascii(bytes), charset) : plain(bytes, host))
  }
  return { value, params }
}
