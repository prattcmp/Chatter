/**
 * A small IMAP client (RFC 9051, and RFC 3501 servers): what Chatter needs to
 * keep a mailbox in step from a person's own device, and no more. Commands go
 * one at a time, always by UID, and it never signs in on a connection that
 * isn't encrypted.
 */
import {
  type Endpoint,
  type Host,
  type Login,
  MailServerError,
  Reader,
  type Socket,
  ascii,
  latin1,
  saslPlain,
  xoauth2,
} from './host.js'
import { isYahooServer } from '../yahoo.js'

const CONNECT_MS = 15_000
const ANSWER_MS = 60_000
/** Longest line taken from a server (a search of a big mailbox is one line). */
const MAX_LINE = 32 * 1024 * 1024
/** Largest piece of a message taken from a server. */
const MAX_LITERAL = 64 * 1024 * 1024
/** UIDs named in one command: servers limit how long a line may be. */
const UIDS_AT_ONCE = 200

export type ListedFolder = {
  path: string
  /** The last part of its path. */
  name: string
  specialUse?: string
  flags: Set<string>
}

export type OpenFolder = { uidValidity: number; uidNext: number; exists: number }

export type Fetched = { uid: number; size: number; flags: Set<string>; source: Uint8Array | null }

/** A parsed answer: words, quoted text and counted bytes, in nested lists. */
export type Token = string | null | Uint8Array | Quoted | Token[]
type Quoted = { text: string }

const isQuoted = (token: Token | undefined): token is Quoted =>
  typeof token === 'object' && token !== null && 'text' in token

/** What a name or a number says, however the server chose to write it. */
export function textOf(token: Token | undefined): string {
  if (typeof token === 'string') return token
  if (token instanceof Uint8Array) return latin1(token)
  if (isQuoted(token)) return token.text
  return ''
}

/** Reads one answer: lines of text, with the counted bytes between them. */
export function parseAnswer(parts: (string | Uint8Array)[]): Token[] {
  const root: Token[] = []
  const open: Token[][] = [root]
  const add = (token: Token) => open[open.length - 1].push(token)
  for (const part of parts) {
    if (typeof part !== 'string') {
      add(part)
      continue
    }
    let i = 0
    while (i < part.length) {
      const char = part[i]
      if (char === ' ') i++
      else if (char === '(') {
        const list: Token[] = []
        add(list)
        open.push(list)
        i++
      } else if (char === ')') {
        if (open.length > 1) open.pop()
        i++
      } else if (char === '"') {
        let text = ''
        for (i++; i < part.length && part[i] !== '"'; i++) {
          if (part[i] === '\\') i++
          text += part[i] ?? ''
        }
        i++
        add({ text })
      } else {
        // A word. BODY[HEADER.FIELDS (To)] is one, spaces and all.
        const start = i
        let bracket = 0
        for (; i < part.length; i++) {
          if (part[i] === '[') bracket++
          else if (part[i] === ']') bracket--
          else if (bracket <= 0 && (part[i] === ' ' || part[i] === '(' || part[i] === ')')) break
        }
        const word = part.slice(start, i)
        add(word.toUpperCase() === 'NIL' ? null : word)
      }
    }
  }
  return root
}

/* -------------------------------- Names ----------------------------------- */

/** Folder names travel in a UTF-7 of IMAP's own (RFC 3501, 5.1.3). */
export function decodeFolderName(name: string) {
  return name.replace(/&([^-]*)-/g, (_all, code: string) => {
    if (!code) return '&'
    let bits = 0
    let held = 0
    let out = ''
    for (const char of code) {
      const value = UTF7.indexOf(char)
      if (value < 0) return `&${code}-`
      held = ((held << 6) | value) & 0x3fffff
      bits += 6
      if (bits >= 16) {
        bits -= 16
        out += String.fromCharCode((held >> bits) & 0xffff)
      }
    }
    return out
  })
}

const UTF7 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+,'

export function encodeFolderName(name: string) {
  return name.replace(/&|[^\x20-\x7e]+/g, (run) => {
    if (run === '&') return '&-'
    let bits = 0
    let held = 0
    let out = ''
    for (let i = 0; i < run.length; i++) {
      held = (held << 16) | run.charCodeAt(i)
      bits += 16
      while (bits >= 6) {
        bits -= 6
        out += UTF7[(held >> bits) & 63]
      }
      held &= (1 << bits) - 1
    }
    if (bits) out += UTF7[(held << (6 - bits)) & 63]
    return `&${out}-`
  })
}

/** "1:3,7" for 1, 2, 3 and 7. */
export function uidSet(uids: number[]) {
  const sorted = [...new Set(uids)].sort((a, b) => a - b)
  const ranges: string[] = []
  for (let i = 0; i < sorted.length;) {
    let end = i
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end] + 1) end++
    ranges.push(end === i ? `${sorted[i]}` : `${sorted[i]}:${sorted[end]}`)
    i = end + 1
  }
  return ranges.join(',')
}

/** The UIDs in a set the server sent, in its order. Null for one that's too long to be true. */
function readUidSet(set: string) {
  const uids: number[] = []
  for (const range of set.split(',')) {
    const [from, to = from] = range.split(':').map(Number)
    if (!Number.isInteger(from) || !Number.isInteger(to) || Math.abs(to - from) > 10_000)
      return null
    for (let uid = Math.min(from, to); uid <= Math.max(from, to); uid++) uids.push(uid)
  }
  return uids
}

/**
 * A server that does only so many messages at a time, newest first (Yahoo:
 * 1,000), says how far it got: its lowest UID (RFC 9738). What's below it
 * hasn't been looked at, and isn't gone.
 */
const stoppedAt = (text: string) => Number(/\[MESSAGELIMIT \d+ (\d+)\]/i.exec(text)?.[1] ?? 0)

const pieces = <T>(list: T[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
    list.slice(i * size, (i + 1) * size)
  )

/* --------------------------------- Client --------------------------------- */

/** Counted bytes to send, once the server says to go on. */
type Argument = string | Uint8Array

export class ImapClient {
  private socket: Socket
  private reader: Reader
  private tags = 0
  private capabilities = new Set<string>()
  /** The folder open now, and whether changes may be made in it. */
  private current: { path: string; writable: boolean } | null = null

  private constructor(socket: Socket) {
    this.socket = socket
    this.reader = new Reader(socket, ANSWER_MS)
  }

  /** Connects, over TLS one way or the other, and signs in. */
  static async open(host: Host, endpoint: Endpoint, login: Login) {
    const client = new ImapClient(await host.connect(endpoint, CONNECT_MS))
    try {
      const greeting = latin1(await client.reader.line(MAX_LINE))
      if (/^\* BYE\b/i.test(greeting)) {
        throw new MailServerError('said', greeting.replace(/^\* BYE\s*(\[[^\]]*\])?\s*/i, ''))
      }
      if (!/^\* (OK|PREAUTH)\b/i.test(greeting)) throw new MailServerError('protocol', greeting)
      if (!endpoint.secure) await client.startTls()
      await client.askCapabilities()
      await client.signIn(login)
      // Yahoo shows only a folder's newest messages (1,000 or so) unless they're
      // asked for by UID alone (RFC 9586), as everything here does.
      if (isYahooServer(endpoint.host) && client.has('UIDONLY')) await client.uidOnly()
      return client
    } catch (error) {
      client.close()
      throw error
    }
  }

  /** Answers name messages by UID from here on: "* 7 UIDFETCH (…)". */
  private async uidOnly() {
    // A server that says no goes on as before.
    await this.run(['ENABLE', 'UIDONLY']).catch((error) => {
      if (!(error instanceof MailServerError && error.kind === 'said')) throw error
    })
  }

  has(capability: string) {
    return this.capabilities.has(capability.toUpperCase())
  }

  private async startTls() {
    await this.askCapabilities()
    if (!this.has('STARTTLS')) {
      throw new MailServerError('tls', 'The server has no secure connection')
    }
    await this.run(['STARTTLS'])
    // Anything already here came before encryption, so someone else may have put it there.
    if (this.reader.waiting) throw new MailServerError('tls', 'Data before the secure connection')
    await this.socket.startTls()
    this.reader = new Reader(this.socket, ANSWER_MS)
    this.capabilities.clear()
  }

  private async askCapabilities() {
    this.capabilities.clear()
    await this.run(['CAPABILITY'], (answer) => {
      if (textOf(answer[0]).toUpperCase() !== 'CAPABILITY') return
      for (const item of answer.slice(1)) this.capabilities.add(textOf(item).toUpperCase())
    })
  }

  private async signIn(login: Login) {
    try {
      if ('accessToken' in login) {
        await this.authenticate('XOAUTH2', xoauth2(login.user, login.accessToken))
      } else if (this.has('AUTH=PLAIN')) {
        await this.authenticate('PLAIN', saslPlain(login.user, login.password))
      } else if (this.has('LOGINDISABLED')) {
        throw new MailServerError('auth', 'The server takes no password')
      } else {
        const utf8 = new TextEncoder()
        await this.run(['LOGIN', utf8.encode(login.user), utf8.encode(login.password)])
      }
    } catch (error) {
      if (error instanceof MailServerError && error.kind === 'said') {
        // Busy, or down for a while: the sign-in itself may be fine.
        if (/\[(UNAVAILABLE|INUSE|LIMIT|SERVERBUG|CONTACTADMIN)\]/i.test(error.said)) throw error
        throw new MailServerError('auth', error.said)
      }
      throw error
    }
    // What a server can do may change once it knows who's asking.
    await this.askCapabilities()
  }

  private async authenticate(mechanism: string, response: string) {
    const direct = this.has('SASL-IR')
    let answered = direct
    await this.run(
      ['AUTHENTICATE', mechanism, ...(direct ? [response] : [])],
      undefined,
      // Asked again after answering: it's an error (XOAUTH2 explains one this
      // way), which an empty line gets it to finish with.
      () => {
        const line = answered ? '' : response
        answered = true
        return line
      }
    )
  }

  /* -------------------------------- Folders -------------------------------- */

  async list(): Promise<ListedFolder[]> {
    const found = new Map<string, ListedFolder>()
    const command = this.has('SPECIAL-USE') && this.has('LIST-EXTENDED')
    const read = (answer: Token[]) => {
      const kind = textOf(answer[0]).toUpperCase()
      if (kind !== 'LIST' && kind !== 'XLIST') return
      const flags = new Set((Array.isArray(answer[1]) ? answer[1] : []).map(textOf))
      const separator = textOf(answer[2])
      const raw = textOf(answer[3])
      const path = decodeFolderName(raw)
      const specialUse = [...flags].find((flag) =>
        /^\\(All|Archive|Drafts|Flagged|Important|Junk|Sent|Trash|Spam)$/i.test(flag)
      )
      found.set(path, {
        path,
        name: separator ? path.slice(path.lastIndexOf(separator) + 1) : path,
        ...(specialUse ? { specialUse: /^\\Spam$/i.test(specialUse) ? '\\Junk' : specialUse } : {}),
        flags: new Set(
          [...flags].map((flag) => (/^\\Noselect$/i.test(flag) ? '\\Noselect' : flag))
        ),
      })
    }
    await this.run(
      command
        ? ['LIST', '""', '"*"', 'RETURN', '(SPECIAL-USE)']
        : [this.has('XLIST') && !this.has('SPECIAL-USE') ? 'XLIST' : 'LIST', '""', '"*"'],
      read
    )
    return [...found.values()]
  }

  async create(path: string) {
    await this.run(['CREATE', this.quote(path)])
    this.current = null
  }

  /** Opens a folder: to look only, or to change what's in it. */
  async openFolder(path: string, writable = false): Promise<OpenFolder> {
    const folder: OpenFolder = { uidValidity: 0, uidNext: 0, exists: 0 }
    this.current = null
    const read = (answer: Token[], text: string) => {
      if (textOf(answer[1]).toUpperCase() === 'EXISTS') folder.exists = Number(textOf(answer[0]))
      const code = /\[(UIDVALIDITY|UIDNEXT) (\d+)\]/i.exec(text)
      if (code) folder[code[1].toUpperCase() === 'UIDNEXT' ? 'uidNext' : 'uidValidity'] = +code[2]
    }
    await this.run([writable ? 'SELECT' : 'EXAMINE', this.quote(path)], read)
    this.current = { path, writable }
    // Not every server says. The newest message's number does as well.
    if (!folder.uidNext && folder.exists) {
      const all = await this.search('UID *')
      folder.uidNext = (all.length ? Math.max(...all) : 0) + 1
    } else folder.uidNext ||= 1
    return folder
  }

  private async within(path: string) {
    if (this.current?.path === path && this.current.writable) return
    await this.openFolder(path, true)
  }

  /* -------------------------------- Messages ------------------------------- */

  /** UIDs in the open folder that fit, such as "UID 10:*". */
  async search(criteria: string): Promise<number[]> {
    const uids: number[] = []
    for (let rest = criteria; ;) {
      const { text } = await this.run(['UID', 'SEARCH', rest], (answer) => {
        if (textOf(answer[0]).toUpperCase() !== 'SEARCH') return
        for (const item of answer.slice(1)) {
          const uid = Number(textOf(item))
          if (Number.isInteger(uid) && uid > 0) uids.push(uid)
        }
      })
      const stopped = stoppedAt(text)
      if (!stopped || stopped <= 1) return [...new Set(uids)]
      rest = `${criteria} UID 1:${stopped - 1}`
    }
  }

  /** Sizes and flags of messages in the open folder. */
  async info(uids: number[]) {
    const found: Fetched[] = []
    for (const some of pieces(uids, UIDS_AT_ONCE)) {
      await this.fetch(some, '(UID FLAGS RFC822.SIZE)', (item) => found.push(item))
    }
    return found
  }

  /** One message whole, or its first `limit` bytes, without marking it read. */
  async source(uid: number, limit?: number): Promise<Uint8Array | null> {
    let source: Uint8Array | null = null
    const part = limit ? `BODY.PEEK[]<0.${limit}>` : 'BODY.PEEK[]'
    await this.fetch([uid], `(UID ${part})`, (item) => {
      if (item.uid === uid && item.source) source = item.source
    })
    return source
  }

  /** The Message-IDs of messages in the open folder, by UID. */
  async messageIds(uids: number[]) {
    const found = new Map<number, string>()
    for (const some of pieces(uids, UIDS_AT_ONCE)) {
      const items = '(UID BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])'
      await this.fetch(some, items, ({ uid, source }) => {
        const id = /<[^<>\s]+>/.exec(source ? latin1(source) : '')
        if (id) found.set(uid, id[0])
      })
    }
    return found
  }

  private async fetch(uids: number[], items: string, each: (item: Fetched) => void) {
    const { text } = await this.run(['UID', 'FETCH', uidSet(uids), items], (answer) => {
      const kind = textOf(answer[1]).toUpperCase()
      if (!['FETCH', 'UIDFETCH'].includes(kind) || !Array.isArray(answer[2])) return
      const uid = kind === 'UIDFETCH' ? Number(textOf(answer[0])) : 0
      const item: Fetched = { uid, size: 0, flags: new Set(), source: null }
      const pairs = answer[2]
      for (let i = 0; i + 1 < pairs.length; i += 2) {
        const name = textOf(pairs[i]).toUpperCase()
        const value = pairs[i + 1]
        if (name === 'UID') item.uid = Number(textOf(value))
        else if (name === 'RFC822.SIZE') item.size = Number(textOf(value))
        else if (name === 'FLAGS' && Array.isArray(value)) item.flags = new Set(value.map(textOf))
        else if (/^BODY\[(HEADER\.FIELDS .*)?\]/.test(name)) {
          item.source = value instanceof Uint8Array ? value : ascii(textOf(value))
        }
      }
      if (item.uid) each(item)
    })
    const stopped = stoppedAt(text)
    const rest = stopped ? uids.filter((uid) => uid < stopped) : []
    if (rest.length) await this.fetch(rest, items, each)
  }

  /** Adds or takes away flags. */
  async flag(path: string, uids: number[], change: 'add' | 'remove', flags: string[]) {
    if (!flags.length || !uids.length) return
    await this.within(path)
    for (const some of pieces(uids, UIDS_AT_ONCE)) {
      const item = change === 'add' ? '+FLAGS.SILENT' : '-FLAGS.SILENT'
      await this.run(['UID', 'STORE', uidSet(some), item, `(${flags.join(' ')})`])
    }
  }

  /** Moves a message. Its UID there, when the server says. */
  async move(path: string, uid: number, to: string): Promise<number | null> {
    await this.within(path)
    let moved: number | null = null
    const read = (_answer: Token[], text: string) => {
      const code = /\[COPYUID \d+ (\S+) (\S+)\]/i.exec(text)
      if (!code) return
      const [from, there] = [readUidSet(code[1]), readUidSet(code[2])]
      moved = from && there ? (there[from.indexOf(uid)] ?? null) : null
    }
    if (this.has('MOVE')) {
      const done = await this.run(['UID', 'MOVE', String(uid), this.quote(to)], read)
      read([], done.text)
    } else {
      const done = await this.run(['UID', 'COPY', String(uid), this.quote(to)], read)
      read([], done.text)
      await this.delete(path, uid)
    }
    return moved
  }

  /** Deletes a message for good. Never anything else that's marked as deleted. */
  async delete(path: string, uid: number) {
    await this.within(path)
    await this.run(['UID', 'STORE', String(uid), '+FLAGS.SILENT', '(\\Deleted)'])
    if (this.has('UIDPLUS')) await this.run(['UID', 'EXPUNGE', String(uid)])
    else {
      const marked = await this.search('DELETED')
      // Others marked it's not ours to clear out: the server drops this one with them.
      if (marked.length === 1 && marked[0] === uid) await this.run(['EXPUNGE'])
    }
  }

  /** Files a message. Its UID, when the server says. */
  async append(path: string, source: Uint8Array, flags: string[]): Promise<number | null> {
    const { text } = await this.run(['APPEND', this.quote(path), `(${flags.join(' ')})`, source])
    return Number(/\[APPENDUID \d+ (\d+)\]/i.exec(text)?.[1]) || null
  }

  /** Signs out and closes. Never rejects. */
  async logout() {
    await this.run(['LOGOUT']).catch(() => undefined)
    this.close()
  }

  close() {
    this.socket.close()
  }

  /* -------------------------------- Commands ------------------------------- */

  private quote(path: string) {
    const name = encodeFolderName(path)
    if (/[\r\n\0]/.test(name)) throw new MailServerError('protocol', 'Not a folder name')
    return `"${name.replace(/["\\]/g, '\\$&')}"`
  }

  /**
   * One command, start to finish. `each` gets every answer on the way;
   * `next` answers when the server asks for more.
   */
  private async run(
    args: Argument[],
    each?: (answer: Token[], text: string) => void,
    next?: (text: string) => string
  ): Promise<{ text: string }> {
    const tag = `C${++this.tags}`
    const literals: Uint8Array[] = []
    let text = tag
    const lines: string[] = []
    for (const arg of args) {
      if (typeof arg === 'string') {
        // Nothing from a message or a name may start a command of its own.
        if (/[\r\n\0]/.test(arg)) throw new MailServerError('protocol', 'Not a command')
        text += ` ${arg}`
      } else {
        lines.push(`${text} {${arg.length}}\r\n`)
        literals.push(arg)
        text = ''
      }
    }
    lines.push(`${text}\r\n`)

    let sent = 0
    await this.socket.write(ascii(lines[sent]))
    for (;;) {
      const parts = await this.answer()
      const first = typeof parts[0] === 'string' ? parts[0] : ''
      if (first.startsWith('+')) {
        if (sent < literals.length) {
          await this.socket.write(literals[sent])
          await this.socket.write(ascii(lines[++sent]))
        } else if (next) await this.socket.write(ascii(`${next(first.slice(1).trim())}\r\n`))
        else throw new MailServerError('protocol', first)
      } else if (first.startsWith('* ')) {
        if (/^\* BYE\b/i.test(first) && args[0] !== 'LOGOUT') {
          throw new MailServerError('closed', first.slice(6).trim())
        }
        parts[0] = first.slice(2)
        each?.(parseAnswer(parts), first)
      } else if (first.startsWith(`${tag} `)) {
        const [, status, said] = /^\S+ (OK|NO|BAD)\b ?(.*)$/i.exec(first) ?? []
        if (!status) throw new MailServerError('protocol', first)
        if (status.toUpperCase() !== 'OK') throw new MailServerError('said', said)
        return { text: said }
      }
      // Anything else: a server talking out of turn.
    }
  }

  /** One answer: its text, and the counted bytes in it. */
  private async answer() {
    const parts: (string | Uint8Array)[] = []
    for (;;) {
      const line = latin1(await this.reader.line(MAX_LINE))
      const literal = /\{(\d+)\+?\}$/.exec(line)
      if (!literal) {
        parts.push(line)
        return parts
      }
      const count = Number(literal[1])
      if (count > MAX_LITERAL) throw new MailServerError('protocol', 'Too large')
      parts.push(line.slice(0, literal.index), await this.reader.bytes(count))
    }
  }
}
