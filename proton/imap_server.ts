/**
 * The bridge's IMAP server: each connection logs in to one Proton account
 * with that account's bridge password, and sees its labels as mailboxes
 * (mailboxes.ts). Implements IMAP4rev1 plus IDLE, UIDPLUS, MOVE,
 * NAMESPACE, ID, UNSELECT, SPECIAL-USE, LITERAL+ and SASL-IR: what Apple
 * Mail, Thunderbird, Outlook and imapflow (the Email tab) use.
 */
import net from 'node:net'
import tls from 'node:tls'
import type { ProtonAccount } from './account.js'
import { LABEL, mailboxNames } from './mailboxes.js'
import {
  type ImapValue,
  type MimePart,
  bodyStructure,
  envelope,
  headerFields,
  parseMime,
  partAt,
} from './mime.js'
import {
  ParseError,
  type Token,
  decodeMailboxName,
  encode,
  encodeMailboxName,
  formatSequenceSet,
  internalDate,
  listMatcher,
  literalMarker,
  parseSequenceSet,
  quote,
  searchDate,
  text,
  tokenize,
} from './imap_protocol.js'

export type Authenticate = (username: string, password: string) => Promise<ProtonAccount | null>

export type ImapServerOptions = {
  authenticate: Authenticate
  /** Implicit TLS on the listening socket. */
  tls?: tls.SecureContextOptions
  /** Offered as STARTTLS on a plain socket. */
  startTls?: tls.SecureContextOptions
  /** Plain-text logins without TLS: only on a loopback address. */
  allowInsecureAuth?: boolean
  maxLiteral?: number
  log?: (message: string, error?: unknown) => void
}

const MAX_LITERAL = 64 * 1024 * 1024
/** Before logging in, a literal is at most a user name or password. */
const MAX_LITERAL_BEFORE_LOGIN = 8 * 1024
const MAX_LINE = 64 * 1024

class Bad extends Error {}
class No extends Error {
  constructor(
    message: string,
    readonly code?: string
  ) {
    super(message)
  }
}

type Selected = {
  name: string
  labelId: string
  readOnly: boolean
  uidValidity: number
  /** Our view, in sequence order; changes only when we tell the client. */
  uids: number[]
  ids: string[]
  flags: Map<string, string>
  dirty: boolean
}

type Command = { tag: string; text: string; literals: Buffer[] }

/* -------------------------------- Session --------------------------------- */

class Session {
  private buffer = Buffer.alloc(0)
  private pending: { text: string; literals: Buffer[] } = { text: '', literals: [] }
  private literalLeft = -1
  private literalParts: Buffer[] = []
  /** Reading past a literal that was refused (too large). */
  private discarding = false
  private queue: Command[] = []
  private busy = false
  private account: ProtonAccount | null = null
  private selected: Selected | null = null
  private idleTag: string | null = null
  private saslTag: string | null = null
  private closed = false
  private onChange = (labels: Set<string>) => this.changed(labels)

  constructor(
    private socket: net.Socket,
    private readonly options: ImapServerOptions,
    private secure: boolean
  ) {
    this.attach(socket)
    this.write('* OK [CAPABILITY ' + this.capabilities() + '] Chatter Proton Bridge ready\r\n')
  }

  private attach(socket: net.Socket) {
    socket.on('data', (chunk: Buffer) => this.receive(chunk))
    socket.on('error', () => this.close())
    socket.on('close', () => this.close())
    socket.setTimeout(30 * 60_000, () => {
      this.write('* BYE Autologout; idle for too long\r\n')
      socket.end()
    })
  }

  private capabilities() {
    const caps = [
      'IMAP4rev1',
      'LITERAL+',
      'SASL-IR',
      'IDLE',
      'UIDPLUS',
      'MOVE',
      'NAMESPACE',
      'ID',
      'UNSELECT',
      'SPECIAL-USE',
      'CHILDREN',
      'ENABLE',
    ]
    if (!this.secure && this.options.startTls) caps.push('STARTTLS')
    if (this.canLogIn()) caps.push('AUTH=PLAIN')
    else caps.push('LOGINDISABLED')
    return caps.join(' ')
  }

  private canLogIn() {
    return this.secure || Boolean(this.options.allowInsecureAuth)
  }

  private write(data: string | Buffer) {
    if (!this.closed && this.socket.writable) this.socket.write(data)
  }

  private untagged(line: string | Buffer) {
    this.write(Buffer.concat([Buffer.from('* '), Buffer.from(line), Buffer.from('\r\n')]))
  }

  private close() {
    if (this.closed) return
    this.closed = true
    this.account?.off('change', this.onChange)
    this.socket.destroy()
  }

  /* ------------------------------- Input -------------------------------- */

  private receive(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    for (;;) {
      if (this.literalLeft >= 0) {
        const take = Math.min(this.literalLeft, this.buffer.length)
        if (take) {
          // A refused literal is read and dropped, never kept.
          if (!this.discarding) this.literalParts.push(this.buffer.subarray(0, take))
          this.buffer = this.buffer.subarray(take)
          this.literalLeft -= take
        }
        if (this.literalLeft > 0) return
        this.literalLeft = -1
        if (!this.discarding) {
          this.pending.literals.push(Buffer.concat(this.literalParts))
          this.pending.text += literalMarker(this.pending.literals.length - 1)
        }
        this.literalParts = []
      }
      const newline = this.buffer.indexOf('\n')
      if (newline < 0) {
        if (this.buffer.length > MAX_LINE) {
          this.write('* BYE Line too long\r\n')
          this.close()
        }
        return
      }
      let line = this.buffer.subarray(0, newline).toString('utf8')
      this.buffer = this.buffer.subarray(newline + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)

      const literal = /\{(\d+)(\+)?\}$/.exec(line)
      if (literal && !this.idleTag && !this.saslTag) {
        const size = Number(literal[1])
        const limit = this.account
          ? (this.options.maxLiteral ?? MAX_LITERAL)
          : MAX_LITERAL_BEFORE_LOGIN
        // The limit is for the whole command, however many literals it has.
        const sofar = this.pending.literals.reduce((sum, l) => sum + l.length, 0)
        if (!this.discarding && size + sofar > limit) {
          const tag = (this.pending.text + line).split(' ')[0] || '*'
          this.write(`${tag} NO [TOOBIG] Too large\r\n`)
          this.pending = { text: '', literals: [] }
          this.discarding = true
          // Without LITERAL+ the client waits for "+" and sends nothing.
          if (!literal[2]) {
            this.discarding = false
            continue
          }
        }
        if (!this.discarding) {
          this.pending.text += line.slice(0, literal.index)
          if (!literal[2]) this.write('+ Ready for literal data\r\n')
        }
        this.literalLeft = size
        continue
      }
      if (this.discarding) {
        // The end of the refused command.
        this.discarding = false
        continue
      }
      const full = { text: this.pending.text + line, literals: this.pending.literals }
      this.pending = { text: '', literals: [] }
      this.line(full)
    }
  }

  private line(input: { text: string; literals: Buffer[] }) {
    if (this.idleTag) {
      if (input.text.trim().toUpperCase() === 'DONE') {
        this.write(`${this.idleTag} OK IDLE terminated\r\n`)
        this.idleTag = null
        this.drain()
      } else {
        this.write(`${this.idleTag} BAD Expected DONE\r\n`)
        this.idleTag = null
      }
      return
    }
    if (this.saslTag) {
      const tag = this.saslTag
      this.saslTag = null
      void this.finishPlain(tag, input.text.trim())
      return
    }
    const space = input.text.indexOf(' ')
    const tag = space > 0 ? input.text.slice(0, space) : input.text
    if (!tag || !/^[\x21-\x7e]+$/.test(tag) || tag.includes('\u0000')) {
      this.write('* BAD Missing tag\r\n')
      return
    }
    this.queue.push({
      tag,
      text: space > 0 ? input.text.slice(space + 1) : '',
      literals: input.literals,
    })
    this.drain()
  }

  private drain() {
    if (this.busy || this.idleTag || this.saslTag) return
    const next = this.queue.shift()
    if (!next) return
    this.busy = true
    void this.run(next).finally(() => {
      this.busy = false
      this.drain()
    })
  }

  private async run(command: Command) {
    const { tag } = command
    try {
      const tokens = tokenize(command.text, command.literals)
      const name = text(tokens.shift()).toUpperCase()
      const result = await this.dispatch(tag, name, tokens)
      if (result !== false) this.write(`${tag} OK ${result ?? `${name} completed`}\r\n`)
    } catch (error) {
      if (error instanceof No) {
        this.write(`${tag} NO ${error.code ? `[${error.code}] ` : ''}${error.message}\r\n`)
      } else if (error instanceof Bad || error instanceof ParseError) {
        this.write(`${tag} BAD ${error.message}\r\n`)
      } else {
        this.options.log?.('IMAP command failed', error)
        const message =
          error instanceof Error ? error.message.replace(/[\r\n]+/g, ' ') : 'Server error'
        this.write(`${tag} NO [SERVERBUG] ${message}\r\n`)
      }
    }
  }

  /* ------------------------------ Dispatch ------------------------------ */

  /** Returns the OK text, or false when the command answered itself. */
  private async dispatch(tag: string, name: string, args: Token[]): Promise<string | false | void> {
    switch (name) {
      case 'CAPABILITY':
        this.untagged(`CAPABILITY ${this.capabilities()}`)
        return
      case 'NOOP':
      case 'CHECK':
        await this.sync(true)
        return
      case 'LOGOUT':
        this.untagged('BYE Logging out')
        this.write(`${tag} OK LOGOUT completed\r\n`)
        this.socket.end()
        return false
      case 'ID':
        this.untagged('ID ("name" "Chatter Proton Bridge" "vendor" "Chatter")')
        return
      case 'ENABLE':
        this.untagged('ENABLED')
        return
      case 'STARTTLS':
        return this.startTls(tag)
    }

    if (!this.account) {
      switch (name) {
        case 'LOGIN':
          if (!this.canLogIn()) throw new No('Use TLS first', 'PRIVACYREQUIRED')
          await this.login(text(args[0]), text(args[1]))
          return `[CAPABILITY ${this.capabilities()}] Logged in`
        case 'AUTHENTICATE': {
          if (!this.canLogIn()) throw new No('Use TLS first', 'PRIVACYREQUIRED')
          if (text(args[0]).toUpperCase() !== 'PLAIN') throw new No('Only PLAIN is supported')
          if (args[1]) return this.finishPlain(tag, text(args[1])).then(() => false as const)
          this.saslTag = tag
          this.write('+ \r\n')
          return false
        }
        default:
          throw new Bad('Log in first')
      }
    }

    const uid = name === 'UID'
    const command = uid ? text(args.shift()).toUpperCase() : name
    switch (command) {
      case 'NAMESPACE':
        this.untagged('NAMESPACE (("" "/")) NIL NIL')
        return
      case 'LIST':
      case 'LSUB':
        return this.list(command, args)
      case 'STATUS':
        return this.status(args)
      case 'SELECT':
      case 'EXAMINE':
        return this.select(args, command === 'EXAMINE')
      case 'CREATE':
        await this.account.createMailbox(this.mailboxArg(args[0]))
        return
      case 'DELETE':
        await this.account.deleteMailbox(this.mailboxArg(args[0]))
        return
      case 'RENAME':
        await this.account.renameMailbox(this.mailboxArg(args[0]), this.mailboxArg(args[1]))
        return
      case 'SUBSCRIBE':
      case 'UNSUBSCRIBE':
        return
      case 'APPEND':
        return this.append(args)
      case 'IDLE':
        await this.sync(true)
        this.idleTag = tag
        this.write('+ idling\r\n')
        return false
    }

    const selected = this.selected
    if (!selected) throw new Bad('Select a mailbox first')
    switch (command) {
      case 'CLOSE':
        if (!selected.readOnly) await this.account.expunge(selected.labelId)
        this.selected = null
        return
      case 'UNSELECT':
        this.selected = null
        return
      case 'EXPUNGE':
        return this.expunge(uid ? text(args[0]) : null)
      case 'SEARCH':
        return this.search(args, uid)
      case 'FETCH':
        return this.fetch(args, uid)
      case 'STORE':
        return this.store(args, uid)
      case 'COPY':
      case 'MOVE':
        return this.transfer(args, uid, command === 'MOVE')
    }
    throw new Bad(`Unknown command ${uid ? 'UID ' : ''}${command}`)
  }

  /* ------------------------------- Login -------------------------------- */

  private async login(username: string, password: string) {
    const account = await this.options.authenticate(username, password)
    if (!account) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      throw new No('Invalid credentials', 'AUTHENTICATIONFAILED')
    }
    this.account = account
    account.on('change', this.onChange)
  }

  private async finishPlain(tag: string, base64: string) {
    try {
      if (base64 === '*') throw new Bad('Authentication cancelled')
      const [, user = '', pass = ''] = Buffer.from(base64, 'base64')
        .toString('utf8')
        .split('\u0000')
      await this.login(user, pass)
      this.write(`${tag} OK [CAPABILITY ${this.capabilities()}] Logged in\r\n`)
    } catch (error) {
      if (error instanceof No) this.write(`${tag} NO [${error.code}] ${error.message}\r\n`)
      else this.write(`${tag} BAD ${(error as Error).message}\r\n`)
    }
    this.drain()
  }

  private startTls(tag: string): false {
    if (this.secure || !this.options.startTls) throw new Bad('TLS not available here')
    this.write(`${tag} OK Begin TLS negotiation now\r\n`)
    const plain = this.socket
    plain.removeAllListeners('data')
    const secure = new tls.TLSSocket(plain, {
      isServer: true,
      secureContext: tls.createSecureContext(this.options.startTls),
    })
    this.socket = secure
    this.secure = true
    this.buffer = Buffer.alloc(0)
    this.attach(secure)
    return false
  }

  /* ----------------------------- Mailboxes ------------------------------ */

  private mailboxArg(token: Token | undefined) {
    const name = decodeMailboxName(text(token))
    return name.toUpperCase() === 'INBOX' ? 'INBOX' : name
  }

  private label(name: string) {
    const labelId = this.account!.mailboxFor(name)
    if (!labelId) throw new No(`No mailbox ${name}`, 'NONEXISTENT')
    return labelId
  }

  private list(command: string, args: Token[]) {
    const reference = decodeMailboxName(text(args[0]))
    const pattern = decodeMailboxName(text(args[1]))
    if (!pattern) {
      this.untagged(`${command} (\\Noselect) "/" ""`)
      return
    }
    const matches = listMatcher(reference + pattern)
    const all = mailboxNames(this.account!.state.labels)
    for (const mailbox of all) {
      if (!matches(mailbox.name)) continue
      const attributes: string[] = []
      if (!mailbox.id) attributes.push('\\Noselect')
      const children = all.some((m) => m.name.startsWith(`${mailbox.name}/`))
      attributes.push(children ? '\\HasChildren' : '\\HasNoChildren')
      if (mailbox.specialUse) attributes.push(mailbox.specialUse)
      this.untagged(
        `${command} (${attributes.join(' ')}) "/" ${quote(encodeMailboxName(mailbox.name))}`
      )
    }
  }

  private status(args: Token[]) {
    const name = this.mailboxArg(args[0])
    const labelId = this.label(name)
    const items = args[1]?.t === 'list' ? args[1].v.map((t) => text(t).toUpperCase()) : []
    const contents = this.account!.contents(labelId)
    const out: string[] = []
    for (const item of items) {
      if (item === 'MESSAGES') out.push(`MESSAGES ${contents.ids.length}`)
      else if (item === 'UIDNEXT') out.push(`UIDNEXT ${contents.uidNext}`)
      else if (item === 'UIDVALIDITY') out.push(`UIDVALIDITY ${contents.uidValidity}`)
      else if (item === 'RECENT') out.push('RECENT 0')
      else if (item === 'UNSEEN') {
        out.push(`UNSEEN ${contents.ids.filter((id) => this.account!.meta(id)?.unread).length}`)
      }
    }
    this.untagged(`STATUS ${quote(encodeMailboxName(name))} (${out.join(' ')})`)
  }

  private select(args: Token[], readOnly: boolean) {
    const name = this.mailboxArg(args[0])
    this.selected = null
    const labelId = this.label(name)
    const contents = this.account!.contents(labelId)
    const selected: Selected = {
      name,
      labelId,
      readOnly,
      uidValidity: contents.uidValidity,
      uids: contents.uids,
      ids: contents.ids,
      flags: new Map(contents.ids.map((id) => [id, this.flagLine(id, labelId)])),
      dirty: false,
    }
    this.selected = selected
    this.untagged('FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft $Forwarded $Junk $NotJunk)')
    this.untagged(
      'OK [PERMANENTFLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft \\*)] Flags permitted'
    )
    this.untagged(`${contents.ids.length} EXISTS`)
    this.untagged('0 RECENT')
    const firstUnseen = contents.ids.findIndex((id) => this.account!.meta(id)?.unread)
    if (firstUnseen >= 0) this.untagged(`OK [UNSEEN ${firstUnseen + 1}] First unseen`)
    this.untagged(`OK [UIDVALIDITY ${contents.uidValidity}] UIDs valid`)
    this.untagged(`OK [UIDNEXT ${contents.uidNext}] Predicted next UID`)
    return `[${readOnly ? 'READ-ONLY' : 'READ-WRITE'}] ${readOnly ? 'EXAMINE' : 'SELECT'} completed`
  }

  private flagLine(id: string, labelId: string) {
    return this.account!.flagsOf(id, labelId).join(' ')
  }

  /* -------------------------------- Sync -------------------------------- */

  private changed(labels: Set<string>) {
    const selected = this.selected
    if (!selected || !labels.has(selected.labelId)) return
    selected.dirty = true
    // While idling, tell the client straight away.
    if (this.idleTag) void this.sync(true)
  }

  /**
   * Tells the client what changed in the selected mailbox: EXPUNGE (only
   * when allowed), new messages (EXISTS) and new flags (FETCH).
   */
  private async sync(allowExpunge: boolean) {
    const selected = this.selected
    if (!selected || !this.account) return
    const now = this.account.contents(selected.labelId)
    if (now.uidValidity !== selected.uidValidity) {
      this.untagged('BYE Mailbox was reset, please reconnect')
      this.socket.end()
      return
    }
    const present = new Set(now.ids)
    if (allowExpunge) {
      for (let i = selected.ids.length - 1; i >= 0; i--) {
        if (!present.has(selected.ids[i])) {
          this.untagged(`${i + 1} EXPUNGE`)
          selected.flags.delete(selected.ids[i])
          selected.ids.splice(i, 1)
          selected.uids.splice(i, 1)
        }
      }
    }
    const known = new Set(selected.ids)
    let added = 0
    now.ids.forEach((id, index) => {
      if (!known.has(id)) {
        selected.ids.push(id)
        selected.uids.push(now.uids[index])
        selected.flags.set(id, this.flagLine(id, selected.labelId))
        added++
      }
    })
    if (added) this.untagged(`${selected.ids.length} EXISTS`)
    selected.ids.forEach((id, index) => {
      if (!present.has(id)) return
      const line = this.flagLine(id, selected.labelId)
      if (selected.flags.get(id) !== line) {
        selected.flags.set(id, line)
        this.untagged(`${index + 1} FETCH (UID ${selected.uids[index]} FLAGS (${line}))`)
      }
    })
    selected.dirty = false
  }

  /** Sequence numbers (0-based indexes) matching a set, by UID or by number. */
  private indexes(set: string, uid: boolean) {
    const selected = this.selected!
    if (uid) {
      const max = selected.uids.at(-1) ?? 0
      const matches = parseSequenceSet(set, max)
      const out: number[] = []
      selected.uids.forEach((u, i) => {
        if (matches(u)) out.push(i)
      })
      // "n:*" with n past the last UID still means the last message.
      if (!out.length && /:\*|^\*$/.test(set) && selected.uids.length) {
        const lo = Number(set.split(':')[0])
        if (set === '*' || lo > max) out.push(selected.uids.length - 1)
      }
      return out
    }
    const count = selected.ids.length
    if (!count) {
      if (/^[\d:*,]+$/.test(set)) return []
    }
    const matches = parseSequenceSet(set, count)
    const out: number[] = []
    for (let i = 0; i < count; i++) if (matches(i + 1)) out.push(i)
    return out
  }

  /* -------------------------------- FETCH ------------------------------- */

  private async fetch(args: Token[], uid: boolean) {
    await this.sync(uid)
    const selected = this.selected!
    const account = this.account!
    const indexes = this.indexes(text(args[0]), uid)
    let items = args[1]?.t === 'list' ? args[1].v.map(text) : [text(args[1])]
    items = items.flatMap((item) => {
      switch (item.toUpperCase()) {
        case 'ALL':
          return ['FLAGS', 'INTERNALDATE', 'RFC822.SIZE', 'ENVELOPE']
        case 'FAST':
          return ['FLAGS', 'INTERNALDATE', 'RFC822.SIZE']
        case 'FULL':
          return ['FLAGS', 'INTERNALDATE', 'RFC822.SIZE', 'ENVELOPE', 'BODY']
        default:
          return [item]
      }
    })
    if (uid && !items.some((i) => i.toUpperCase() === 'UID')) items.unshift('UID')

    const needsLiteral = items.some((item) =>
      /^(RFC822(\.HEADER|\.TEXT)?|ENVELOPE|BODYSTRUCTURE|BODY(\.PEEK)?\[.*|BODY)$/i.test(
        item.split('<')[0]
      )
    )
    const marksSeen =
      !selected.readOnly && items.some((item) => /^(BODY\[|RFC822$|RFC822\.TEXT$)/i.test(item))

    const toMark: string[] = []
    for (const index of indexes) {
      const id = selected.ids[index]
      const meta = account.meta(id)
      if (!meta) continue
      let literal: Buffer | null = null
      let parsed: MimePart | null = null
      if (needsLiteral) {
        literal = await account.literal(id)
        parsed = parseMime(literal)
      }
      const parts: Buffer[] = []
      const add = (name: string, value: ImapValue | Buffer, atoms = false) =>
        parts.push(Buffer.concat([Buffer.from(`${name} `), encode(value as ImapValue, atoms)]))

      if (marksSeen && meta.unread) toMark.push(id)
      for (const raw of items) {
        const item = raw.toUpperCase()
        if (item === 'UID') parts.push(Buffer.from(`UID ${selected.uids[index]}`))
        else if (item === 'FLAGS') {
          const flags = account.flagsOf(id, selected.labelId)
          if (marksSeen && meta.unread) flags.unshift('\\Seen')
          parts.push(Buffer.from(`FLAGS (${flags.join(' ')})`))
        } else if (item === 'INTERNALDATE')
          parts.push(Buffer.from(`INTERNALDATE "${internalDate(meta.time)}"`))
        else if (item === 'RFC822.SIZE')
          parts.push(Buffer.from(`RFC822.SIZE ${await account.size(id)}`))
        else if (item === 'ENVELOPE') add('ENVELOPE', envelope(parsed!))
        else if (item === 'BODYSTRUCTURE') add('BODYSTRUCTURE', bodyStructure(parsed!, true), true)
        else if (item === 'BODY') add('BODY', bodyStructure(parsed!, false), true)
        else if (item === 'RFC822') add('RFC822', literal!)
        else if (item === 'RFC822.HEADER') add('RFC822.HEADER', parsed!.header)
        else if (item === 'RFC822.TEXT') add('RFC822.TEXT', parsed!.body)
        else if (item.startsWith('BODY[') || item.startsWith('BODY.PEEK[')) {
          const { label, data } = this.section(raw, parsed!, literal!)
          parts.push(Buffer.concat([Buffer.from(`${label} `), encode(data)]))
        } else if (item === 'MODSEQ') continue
        else throw new Bad(`Unknown FETCH item ${raw}`)
      }
      this.write(
        Buffer.concat([
          Buffer.from(`* ${index + 1} FETCH (`),
          ...parts.flatMap((p, i) => (i ? [Buffer.from(' '), p] : [p])),
          Buffer.from(')\r\n'),
        ])
      )
    }
    if (toMark.length) {
      await account.setFlags(selected.labelId, toMark, 'add', ['\\Seen'])
      for (const id of toMark) selected.flags.set(id, this.flagLine(id, selected.labelId))
    }
  }

  /** BODY[section]<partial>: the bytes asked for, and how to name them in the reply. */
  private section(raw: string, root: MimePart, literal: Buffer) {
    const match = /^BODY(?:\.PEEK)?\[([^\]]*)\](?:<(\d+)(?:\.(\d+))?>)?$/i.exec(raw)
    if (!match) throw new Bad(`Bad section ${raw}`)
    const spec = match[1]
    const [, pathText = '', rest = ''] =
      /^([\d.]*?)(?:\.?)((?:HEADER|TEXT|MIME).*)?$/i.exec(spec) ?? []
    const path = pathText ? pathText.replace(/\.$/, '').split('.').filter(Boolean).map(Number) : []
    const what = rest.toUpperCase()

    let data: Buffer
    if (!path.length && !what) data = literal
    else {
      const part = path.length ? partAt(root, path) : root
      if (!part) data = Buffer.alloc(0)
      else {
        // HEADER and TEXT of a message/rfc822 part mean the message inside it.
        const message = path.length && part.message ? part.message : part
        if (!what) data = path.length ? part.body : literal
        else if (what === 'MIME') data = part.header
        else if (what === 'HEADER') data = message.header
        else if (what === 'TEXT') data = message.body
        else if (what.startsWith('HEADER.FIELDS')) {
          const names = /\(([^)]*)\)/.exec(rest)?.[1].trim().split(/\s+/).filter(Boolean) ?? []
          data = headerFields(message.header, names, what.startsWith('HEADER.FIELDS.NOT'))
        } else throw new Bad(`Bad section ${raw}`)
      }
    }
    let label = `BODY[${spec}]`
    if (match[2] !== undefined) {
      const start = Number(match[2])
      const length = match[3] !== undefined ? Number(match[3]) : data.length
      data = data.subarray(start, start + length)
      label += `<${start}>`
    }
    return { label, data }
  }

  /* -------------------------------- STORE ------------------------------- */

  private async store(args: Token[], uid: boolean) {
    await this.sync(uid)
    const selected = this.selected!
    if (selected.readOnly) throw new No('Mailbox is read-only')
    const indexes = this.indexes(text(args[0]), uid)
    const action = text(args[1]).toUpperCase()
    const flagTokens = args[2]?.t === 'list' ? args[2].v : args.slice(2)
    const flags = flagTokens.map(text)
    const silent = action.endsWith('.SILENT')
    const mode = action.startsWith('+') ? 'add' : action.startsWith('-') ? 'remove' : 'set'
    const ids = indexes.map((i) => selected.ids[i])
    await this.account!.setFlags(selected.labelId, ids, mode, flags)
    for (const index of indexes) {
      const id = selected.ids[index]
      const line = this.flagLine(id, selected.labelId)
      selected.flags.set(id, line)
      if (!silent) {
        this.untagged(
          `${index + 1} FETCH (${uid ? `UID ${selected.uids[index]} ` : ''}FLAGS (${line}))`
        )
      }
    }
  }

  /* ------------------------------- EXPUNGE ------------------------------ */

  private async expunge(uidSet: string | null) {
    const selected = this.selected!
    if (selected.readOnly) throw new No('Mailbox is read-only')
    const only = uidSet
      ? new Set(this.indexes(uidSet, true).map((i) => selected.ids[i]))
      : undefined
    await this.account!.expunge(selected.labelId, only)
    await this.sync(true)
  }

  /* --------------------------------- COPY ------------------------------- */

  private async transfer(args: Token[], uid: boolean, move: boolean) {
    await this.sync(uid)
    const selected = this.selected!
    const indexes = this.indexes(text(args[0]), uid)
    const target = this.mailboxArg(args[1])
    const toLabel = this.account!.mailboxFor(target)
    if (!toLabel) throw new No(`No mailbox ${target}`, 'TRYCREATE')
    if (!indexes.length) return move ? 'MOVE completed' : 'COPY completed'
    const ids = indexes.map((i) => selected.ids[i])
    const sourceUids = indexes.map((i) => selected.uids[i])
    await this.account!.transfer(selected.labelId, toLabel, ids, move)
    const dest = this.account!.contents(toLabel)
    const destUids = ids.map((id) => dest.uids[dest.ids.indexOf(id)]).filter((u) => u !== undefined)
    const code =
      destUids.length === sourceUids.length
        ? `[COPYUID ${dest.uidValidity} ${formatSequenceSet(sourceUids)} ${formatSequenceSet(destUids)}] `
        : ''
    if (move) {
      this.untagged(`OK ${code}Moved`)
      await this.sync(true)
      return 'MOVE completed'
    }
    await this.sync(uid)
    return `${code}COPY completed`
  }

  /* -------------------------------- APPEND ------------------------------ */

  private async append(args: Token[]) {
    const name = this.mailboxArg(args.shift())
    const labelId = this.account!.mailboxFor(name)
    if (!labelId) throw new No(`No mailbox ${name}`, 'TRYCREATE')
    let flags: string[] = []
    if (args[0]?.t === 'list') flags = (args.shift() as { v: Token[] }).v.map(text)
    if (args[0] && args[0].t === 'string') args.shift() // date-time
    const literal = args[0]
    if (!literal || literal.t !== 'literal') throw new Bad('Expected the message as a literal')
    if (labelId === LABEL.allMail || labelId === LABEL.starred) {
      throw new No('Messages can’t be added to this mailbox directly')
    }
    const id = await this.account!.append(labelId, literal.v, flags)
    const contents = this.account!.contents(labelId)
    const newUid = contents.uids[contents.ids.indexOf(id)]
    if (this.selected?.labelId === labelId) await this.sync(false)
    return newUid ? `[APPENDUID ${contents.uidValidity} ${newUid}] APPEND completed` : undefined
  }

  /* -------------------------------- SEARCH ------------------------------ */

  private async search(args: Token[], uid: boolean) {
    await this.sync(uid)
    const selected = this.selected!
    if (args[0]?.t === 'atom' && args[0].v.toUpperCase() === 'CHARSET') args.splice(0, 2)
    const matches: number[] = []
    for (let index = 0; index < selected.ids.length; index++) {
      if (await this.matches(args, index)) matches.push(uid ? selected.uids[index] : index + 1)
    }
    this.untagged(`SEARCH${matches.length ? ` ${matches.join(' ')}` : ''}`)
  }

  /** Whether the message at `index` matches every key in `keys`. */
  private async matches(keys: Token[], index: number): Promise<boolean> {
    const list = [...keys]
    while (list.length) {
      if (!(await this.matchOne(list, index))) return false
    }
    return true
  }

  private async matchOne(keys: Token[], index: number): Promise<boolean> {
    const token = keys.shift()!
    const selected = this.selected!
    const account = this.account!
    const id = selected.ids[index]
    const meta = account.meta(id)
    if (!meta) return false
    if (token.t === 'list') return this.matches(token.v, index)
    const key = text(token).toUpperCase()
    const flags = account.flagsOf(id, selected.labelId)
    const has = (flag: string) => flags.some((f) => f.toLowerCase() === flag.toLowerCase())
    const includes = (haystack: string, needle: string) =>
      haystack.toLowerCase().includes(needle.toLowerCase())
    const header = async (name: string) => {
      const parsed = parseMime(await account.literal(id))
      return parsed.fields
        .filter(([n]) => n === name.toLowerCase())
        .map(([, v]) => v)
        .join('\n')
    }
    const day = (seconds: number) => Math.floor(seconds / 86400) * 86400
    const sentTime = async () => {
      const value = Date.parse((await header('date')) || '')
      return Number.isNaN(value) ? meta.time : value / 1000
    }

    if (/^[\d*:,]+$/.test(key)) {
      return this.indexes(key, false).includes(index)
    }
    switch (key) {
      case 'ALL':
        return true
      case 'ANSWERED':
        return has('\\Answered')
      case 'UNANSWERED':
        return !has('\\Answered')
      case 'DELETED':
        return has('\\Deleted')
      case 'UNDELETED':
        return !has('\\Deleted')
      case 'DRAFT':
        return has('\\Draft')
      case 'UNDRAFT':
        return !has('\\Draft')
      case 'FLAGGED':
        return has('\\Flagged')
      case 'UNFLAGGED':
        return !has('\\Flagged')
      case 'SEEN':
        return has('\\Seen')
      case 'UNSEEN':
        return !has('\\Seen')
      case 'NEW':
      case 'RECENT':
        return false
      case 'OLD':
        return true
      case 'KEYWORD':
        return has(text(keys.shift()))
      case 'UNKEYWORD':
        return !has(text(keys.shift()))
      case 'FROM':
        return includes(meta.from, text(keys.shift()))
      case 'TO':
        return includes(meta.to, text(keys.shift()))
      case 'CC':
        return includes(meta.cc, text(keys.shift()))
      case 'BCC':
        return includes(meta.bcc, text(keys.shift()))
      case 'SUBJECT':
        return includes(meta.subject, text(keys.shift()))
      case 'HEADER': {
        const name = text(keys.shift())
        const value = text(keys.shift())
        const found = await header(name)
        return value ? includes(found, value) : found.length > 0
      }
      case 'BODY':
      case 'TEXT': {
        const needle = text(keys.shift())
        const literal = await account.literal(id)
        const haystack = key === 'BODY' ? parseMime(literal).body : literal
        return includes(haystack.toString('utf8'), needle)
      }
      case 'BEFORE':
        return day(meta.time) < searchDate(text(keys.shift()))
      case 'ON':
        return day(meta.time) === searchDate(text(keys.shift()))
      case 'SINCE':
        return day(meta.time) >= searchDate(text(keys.shift()))
      case 'SENTBEFORE':
        return day(await sentTime()) < searchDate(text(keys.shift()))
      case 'SENTON':
        return day(await sentTime()) === searchDate(text(keys.shift()))
      case 'SENTSINCE':
        return day(await sentTime()) >= searchDate(text(keys.shift()))
      case 'LARGER':
        return (await account.size(id)) > Number(text(keys.shift()))
      case 'SMALLER':
        return (await account.size(id)) < Number(text(keys.shift()))
      case 'UID': {
        const set = text(keys.shift())
        return this.indexes(set, true).includes(index)
      }
      case 'NOT':
        return !(await this.matchOne(keys, index))
      case 'OR': {
        const left = await this.matchOne(keys, index)
        const right = await this.matchOne(keys, index)
        return left || right
      }
      default:
        throw new Bad(`Unknown search key ${key}`)
    }
  }
}

/* --------------------------------- Server --------------------------------- */

export class ImapServer {
  private server: net.Server | null = null
  private readonly sockets = new Set<net.Socket>()

  constructor(private readonly options: ImapServerOptions) {}

  listen(port: number, host: string) {
    const secure = Boolean(this.options.tls)
    const onConnection = (socket: net.Socket) => {
      this.sockets.add(socket)
      socket.on('close', () => this.sockets.delete(socket))
      new Session(socket, this.options, secure)
    }
    this.server = secure
      ? tls.createServer(this.options.tls!, onConnection)
      : net.createServer(onConnection)
    return new Promise<number>((resolve, reject) => {
      this.server!.once('error', reject)
      this.server!.listen(port, host, () => {
        const address = this.server!.address()
        resolve(typeof address === 'object' && address ? address.port : port)
      })
    })
  }

  async close() {
    for (const socket of this.sockets) socket.destroy()
    await new Promise<void>((resolve) =>
      this.server ? this.server.close(() => resolve()) : resolve()
    )
  }
}
