/**
 * Just enough MIME for an IMAP server: a message's parts with their raw
 * bytes kept, so BODY[1.2], BODY[HEADER.FIELDS (...)], BODYSTRUCTURE and
 * ENVELOPE can be answered byte for byte from the literal.
 */
import addressparser from 'nodemailer/lib/addressparser'

export type MimePart = {
  /** The header block, with the blank line after it. */
  header: Buffer
  body: Buffer
  /** Lower-case names, unfolded values, in order. */
  fields: [name: string, value: string][]
  type: string
  subtype: string
  params: Record<string, string>
  parts: MimePart[]
  /** For message/rfc822: the message inside. */
  message?: MimePart
}

/* --------------------------------- Parsing -------------------------------- */

function headerEnd(raw: Buffer) {
  const crlf = raw.indexOf('\r\n\r\n')
  const lf = raw.indexOf('\n\n')
  if (crlf >= 0 && (lf < 0 || crlf <= lf)) return crlf + 4
  if (lf >= 0) return lf + 2
  // Only a header, or only a body (no header lines at all).
  return /^[\x21-\x39\x3b-\x7e]+:/.test(raw.subarray(0, 100).toString('latin1')) ? raw.length : 0
}

export function parseFields(header: string): [string, string][] {
  const fields: [string, string][] = []
  for (const line of header.split(/\r?\n/)) {
    if (!line) continue
    if (/^[ \t]/.test(line) && fields.length) {
      fields[fields.length - 1][1] += ` ${line.trim()}`
      continue
    }
    const colon = line.indexOf(':')
    if (colon > 0)
      fields.push([line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()])
  }
  return fields
}

/** A structured value: `text/plain; charset="utf-8"` → value and params. */
export function parseParams(value: string) {
  const [first, ...rest] = splitOutsideQuotes(value, ';')
  const params: Record<string, string> = {}
  for (const piece of rest) {
    const eq = piece.indexOf('=')
    if (eq < 0) continue
    const name = piece.slice(0, eq).trim().toLowerCase()
    let val = piece.slice(eq + 1).trim()
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1).replace(/\\(.)/g, '$1')
    if (name) params[name] = val
  }
  return { value: (first ?? '').trim(), params }
}

function splitOutsideQuotes(value: string, separator: string) {
  const out: string[] = []
  let current = ''
  let quoted = false
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === '\\' && quoted) {
      current += ch + (value[++i] ?? '')
      continue
    }
    if (ch === '"') quoted = !quoted
    if (ch === separator && !quoted) {
      out.push(current)
      current = ''
    } else current += ch
  }
  out.push(current)
  return out
}

export function field(part: Pick<MimePart, 'fields'>, name: string) {
  return part.fields.find(([n]) => n === name)?.[1]
}

/** The parts between boundary lines; preamble and epilogue left out. */
function splitMultipart(body: Buffer, boundary: string) {
  const parts: Buffer[] = []
  const delimiter = `--${boundary}`
  let start = -1
  let pos = 0
  while (pos <= body.length) {
    const next = body.indexOf(delimiter, pos)
    if (next < 0) break
    const atLineStart = next === 0 || body[next - 1] === 0x0a
    const after = body.subarray(next + delimiter.length, next + delimiter.length + 2).toString()
    if (!atLineStart) {
      pos = next + delimiter.length
      continue
    }
    if (start >= 0) {
      // The line break before the delimiter belongs to it.
      let end = next
      if (body[end - 1] === 0x0a) end--
      if (body[end - 1] === 0x0d) end--
      parts.push(body.subarray(start, Math.max(start, end)))
    }
    if (after === '--') return parts
    const lineEnd = body.indexOf('\n', next)
    if (lineEnd < 0) break
    start = lineEnd + 1
    pos = start
  }
  if (start >= 0 && start < body.length) parts.push(body.subarray(start))
  return parts
}

export function parseMime(raw: Buffer, depth = 0): MimePart {
  const end = headerEnd(raw)
  const header = raw.subarray(0, end)
  const body = raw.subarray(end)
  const fields = parseFields(header.toString('latin1'))
  const contentType = parseParams(
    field({ fields }, 'content-type') ?? 'text/plain; charset=us-ascii'
  )
  let [type, subtype] = contentType.value.toLowerCase().split('/')
  if (!type || !subtype) [type, subtype] = ['text', 'plain']
  const part: MimePart = {
    header,
    body,
    fields,
    type,
    subtype,
    params: contentType.params,
    parts: [],
  }
  if (depth > 20) return part
  if (type === 'multipart' && contentType.params.boundary) {
    part.parts = splitMultipart(body, contentType.params.boundary).map((p) =>
      parseMime(p, depth + 1)
    )
  } else if (type === 'message' && subtype === 'rfc822') {
    part.message = parseMime(body, depth + 1)
  }
  return part
}

/* -------------------------------- Sections -------------------------------- */

/** The part at a section path like [1, 2], or null. */
export function partAt(root: MimePart, path: number[]): MimePart | null {
  let part: MimePart = root
  for (const index of path) {
    const container = part.type === 'message' && part.message ? part.message : part
    if (container.type === 'multipart') {
      const next = container.parts[index - 1]
      if (!next) return null
      part = next
    } else if (index === 1) {
      // A single-part body is its own part 1.
      part = container
    } else return null
  }
  return part
}

/** Header lines whose names are (or, with `not`, aren't) in the list, then the blank line. */
export function headerFields(header: Buffer, names: string[], not: boolean) {
  const wanted = new Set(names.map((n) => n.toLowerCase()))
  const lines = header.toString('latin1').split(/\r?\n/)
  const out: string[] = []
  let keep = false
  for (const line of lines) {
    if (!line) continue
    if (/^[ \t]/.test(line)) {
      if (keep) out.push(line)
      continue
    }
    const name = line
      .slice(0, Math.max(0, line.indexOf(':')))
      .trim()
      .toLowerCase()
    keep = wanted.has(name) !== not
    if (keep) out.push(line)
  }
  return Buffer.from(`${out.map((l) => `${l}\r\n`).join('')}\r\n`, 'latin1')
}

/* ----------------------------- IMAP structures ---------------------------- */

export const nil: unique symbol = Symbol('NIL')
/** An IMAP value: a string (quoted or literal), number, NIL, or a list. */
export type ImapValue = string | number | typeof nil | Buffer | ImapValue[]

function lineCount(body: Buffer) {
  let lines = 0
  for (const byte of body) if (byte === 0x0a) lines++
  if (body.length && body[body.length - 1] !== 0x0a) lines++
  return lines
}

const paramList = (params: Record<string, string>): ImapValue =>
  Object.keys(params).length
    ? Object.entries(params).flatMap(([k, v]) => [k.toUpperCase(), v])
    : nil

function disposition(part: MimePart): ImapValue {
  const value = field(part, 'content-disposition')
  if (!value) return nil
  const parsed = parseParams(value)
  return [parsed.value.toUpperCase(), paramList(parsed.params)]
}

/** BODYSTRUCTURE (extended) or BODY (basic). */
export function bodyStructure(part: MimePart, extended: boolean): ImapValue {
  if (part.type === 'multipart') {
    const children: ImapValue[] = part.parts.length
      ? part.parts.map((p) => bodyStructure(p, extended))
      : [bodyStructure(parseMime(Buffer.from('\r\n')), extended)]
    const out: ImapValue[] = [...children, part.subtype.toUpperCase()]
    if (extended) {
      const params = { ...part.params }
      out.push(paramList(params), disposition(part), nil, nil)
    }
    return out
  }
  const encoding = (field(part, 'content-transfer-encoding') ?? '7bit').toUpperCase()
  const out: ImapValue[] = [
    part.type.toUpperCase(),
    part.subtype.toUpperCase(),
    paramList(part.params),
    field(part, 'content-id') ?? nil,
    field(part, 'content-description') ?? nil,
    encoding,
    part.body.length,
  ]
  if (part.type === 'message' && part.subtype === 'rfc822' && part.message) {
    out.push(envelope(part.message), bodyStructure(part.message, extended), lineCount(part.body))
  } else if (part.type === 'text') {
    out.push(lineCount(part.body))
  }
  if (extended) {
    out.push(
      field(part, 'content-md5') ?? nil,
      disposition(part),
      nil,
      field(part, 'content-location') ?? nil
    )
  }
  return out
}

function addresses(value: string | undefined): ImapValue {
  if (!value) return nil
  const list: ImapValue[] = []
  for (const entry of addressparser(value)) {
    if ('group' in entry && entry.group) {
      list.push([nil, nil, entry.name || '', nil])
      for (const member of entry.group)
        list.push(address(member as { name: string; address: string }))
      list.push([nil, nil, nil, nil])
    } else list.push(address(entry as { name: string; address: string }))
  }
  return list.length ? list : nil
}

function address(entry: { name: string; address: string }): ImapValue {
  const at = entry.address.lastIndexOf('@')
  const mailbox = at >= 0 ? entry.address.slice(0, at) : entry.address
  const host = at >= 0 ? entry.address.slice(at + 1) : nil
  return [entry.name || nil, nil, mailbox || nil, host]
}

export function envelope(message: MimePart): ImapValue {
  const get = (name: string) => field(message, name)
  const from = addresses(get('from'))
  const sender = get('sender') ? addresses(get('sender')) : from
  const replyTo = get('reply-to') ? addresses(get('reply-to')) : from
  return [
    get('date') ?? nil,
    get('subject') ?? nil,
    from,
    sender,
    replyTo,
    addresses(get('to')),
    addresses(get('cc')),
    addresses(get('bcc')),
    get('in-reply-to') ?? nil,
    get('message-id') ?? nil,
  ]
}
