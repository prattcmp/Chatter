#!/usr/bin/env node
/**
 * A stand-in for Proton Mail Bridge's own program, for tests: it's started the
 * same way, answers the same calls on its private socket (Bridge's
 * bridge.proto), and has an IMAP and an SMTP server like Bridge's. Proton isn't
 * involved. Who it knows, each with the password "<name> password":
 *
 * - ada: a code from an app, 424242;   - grace: only the password;
 * - linus: a code, and a second password for the mailbox, "linus mailbox";
 * - hedy: Proton's human check first, done once the file "checked" is there;
 * - freddy: no paid plan;              - rosalind: only a security key;
 * - never: no answer comes;
 * - marie: signs in with that or her address, and is called something else.
 *
 * What it was asked is in calls.log, without any secrets.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createSecureServer } from 'node:http2'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { certificate } from './certificates.ts'

const require = createRequire(import.meta.url)
const hoodiecrow = require('hoodiecrow-imap')
const { SMTPServer } = require('smtp-server')

const { XDG_CONFIG_HOME, XDG_DATA_HOME, TMPDIR } = process.env
const stateFile = join(XDG_DATA_HOME, 'state.json')
const note = (line) => appendFileSync(join(XDG_DATA_HOME, 'calls.log'), `${line}\n`)
// So a test can see that it gets nothing of Chatter's.
writeFileSync(join(XDG_DATA_HOME, 'env.json'), JSON.stringify(process.env))

/* ----------------------------- Protocol buffers ---------------------------- */

function varint(value) {
  const bytes = []
  for (; value > 127; value >>>= 7) bytes.push((value & 127) | 128)
  return Buffer.from([...bytes, value])
}
/** [field, value] pairs; an array of pairs is a message in it. */
const message = (...fields) =>
  Buffer.concat(
    fields.flatMap(([field, value]) => {
      if (typeof value === 'number') return [varint(field << 3), varint(value)]
      if (value.double) return [varint((field << 3) | 1), value.double]
      const bytes = Array.isArray(value) ? message(...value) : Buffer.from(value)
      return [varint((field << 3) | 2), varint(bytes.length), bytes]
    })
  )
function read(bytes) {
  const fields = {}
  let at = 0
  const number = () => {
    let value = 0
    for (let shift = 0; ; shift += 7) {
      const byte = bytes[at++]
      value |= (byte & 127) << shift
      if (byte < 128) return value
    }
  }
  while (at < bytes.length) {
    const tag = number()
    if ((tag & 7) === 0) fields[tag >> 3] = number()
    else {
      const size = number()
      fields[tag >> 3] = bytes.subarray(at, at + size).toString()
      at += size
    }
  }
  return fields
}
const framed = (bytes) => {
  const head = Buffer.alloc(5)
  head.writeUInt32BE(bytes.length, 1)
  return Buffer.concat([head, bytes])
}

/* ---------------------------------- State ---------------------------------- */

const state = existsSync(stateFile)
  ? JSON.parse(readFileSync(stateFile, 'utf8'))
  : { users: [], cert: null }
if (!state.cert) {
  const { cert, keyPem } = certificate({ name: '127.0.0.1', hosts: ['127.0.0.1'] })
  Object.assign(state, { cert, key: keyPem })
}
const save = () => writeFileSync(stateFile, JSON.stringify(state))
save()

const allowed = (name, password) =>
  state.users.some(
    (user) => user.connected && user.emails.includes(name) && user.password === password
  )

/* --------------------------------- Its mail -------------------------------- */

const letter = [
  ...['From: Proton <hello@proton.example>', 'To: you@proton.me', 'Subject: Welcome'],
  ...[`Date: ${new Date().toUTCString()}`, 'Message-ID: <welcome@proton.example>', '', 'Hello'],
].join('\r\n')
const credentials = { key: state.key, cert: state.cert }
const imap = hoodiecrow({
  plugins: ['STARTTLS', 'SPECIAL-USE', 'UIDPLUS', 'MOVE'],
  credentials,
  storage: {
    'INBOX': { messages: [{ raw: letter }] },
    '': {
      folders: {
        'Sent': { 'special-use': '\\Sent' },
        'All Mail': { flags: ['\\All'], messages: [{ raw: letter }] },
      },
    },
  },
})
const syncUsers = () => {
  const signedIn = state.users.filter((user) => user.connected)
  imap.users = Object.fromEntries(
    signedIn.flatMap(({ emails, password }) => emails.map((email) => [email, { password }]))
  )
}
syncUsers()

const smtp = new SMTPServer({
  ...credentials,
  logger: false,
  onAuth: ({ username, password }, session, callback) =>
    session.secure && allowed(username, password)
      ? callback(null, { user: username })
      : callback(new Error('Invalid login')),
  onData(stream, session, callback) {
    stream.resume()
    stream.on('end', () => {
      note(`sent ${session.user} ${session.envelope.rcptTo.map((to) => to.address).join(',')}`)
      callback()
    })
  },
})

const listening = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
// As in tests/imap.ts: without this, each command waits for a delayed ACK.
imap.server.prependListener('connection', (socket) => socket.setNoDelay(true))
await listening(imap)
await listening(smtp.server ?? createServer())
const ports = () => [
  [1, imap.address().port],
  [2, smtp.server.address().port],
]

/* --------------------------------- Sign-ins -------------------------------- */

/** The one stream of events, and what came before it. */
let events = null
const queued = []
const tell = (...event) => {
  const bytes = framed(message(event))
  if (events) events.write(bytes)
  else queued.push(bytes)
}
const login = (...event) => void setTimeout(() => tell(2, [event]), 20)
const refused = (type, said = '') => login(1, [[1, type], ...(said ? [[2, said]] : [])])

const PEOPLE = {
  ada: { totp: true },
  grace: {},
  linus: { totp: true, second: true },
  hedy: { check: true },
  freddy: { free: true },
  rosalind: { key: true },
  never: { never: true },
  marie: { username: 'mcurie', emails: ['mcurie@proton.me', 'marie@pm.me'] },
}
/** The sign-in that's under way: there's only ever one, as in Bridge. */
let current = null

function finish() {
  const { name } = current
  current = null
  let user = state.users.find((one) => one.name === name)
  if (!user) {
    const password = randomBytes(16).toString('base64url')
    const { username = name, emails = [`${name}@proton.me`] } = PEOPLE[name]
    user = { id: randomUUID(), name, username, emails, password }
    state.users.push(user)
  }
  user.connected = true
  save()
  syncUsers()
  login(4, [[1, user.id]])
}

const secret = (text = '') => Buffer.from(text, 'base64').toString()
const userMessage = (user) => [
  [1, user.id],
  [2, user.username],
  [4, user.connected ? 2 : 0],
  [8, user.password],
  ...user.emails.map((email) => [9, email]),
]
const find = (request) => state.users.find((user) => user.id === request[1])

const CALLS = {
  Login(request) {
    const name = request[1].split('@')[0].toLowerCase()
    const who = PEOPLE[name]
    note(`login ${name}${request[3] ? ' checked' : ''}`)
    if (who?.never) return
    // The check wasn't finished: Proton takes nothing more for it.
    const checked = existsSync(join(XDG_DATA_HOME, 'checked'))
    if (who?.check && request[3] && !checked) return refused(7, 'Not verified')
    if (who?.check && !checked) {
      return login(6, [[1, 'https://verify.proton.me/?methods=captcha&token=made-up']])
    }
    if (!who || secret(request[2]) !== `${name} password`) return refused(0)
    if (who.free) return refused(1)
    if (who.key) return login(7, [[1, name]])
    if (state.users.some((user) => user.name === name && user.connected)) return login(5, [[1, '']])
    current = { name, ...who }
    if (who.totp) return login(2, [[1, name]])
    finish()
  },
  Login2FA(request) {
    if (!current) return refused(4)
    if (secret(request[2]) !== '424242') return refused(3)
    if (current.second) return login(3, [[1, current.name]])
    finish()
  },
  Login2Passwords(request) {
    if (!current) return refused(6)
    if (secret(request[2]) !== `${current.name} mailbox`) return refused(5)
    finish()
  },
  LoginAbort() {
    note('abort')
    current = null
  },
  GetUserList: () => message(...state.users.map((user) => [1, userMessage(user)])),
  GetUser: (request) => message(...userMessage(find(request))),
  RemoveUser(request) {
    const user = find(request)
    note(`remove ${user.name}`)
    // In a moment, as Bridge does.
    setTimeout(() => {
      state.users = state.users.filter((one) => one !== user)
      save()
      syncUsers()
    }, 50)
  },
  LogoutUser(request) {
    const user = find(request)
    note(`sign out ${user.name}`)
    user.connected = false
    save()
    syncUsers()
  },
  MailServerSettings: () => message(...ports()),
  ExportTLSCertificates(request) {
    setTimeout(() => {
      writeFileSync(join(request[1], 'cert.pem'), state.cert)
      writeFileSync(join(request[1], 'key.pem'), state.key)
    }, 20)
  },
  SetIsAutomaticUpdateOn: (request) => void note(`updates ${request[1] ?? 0}`),
  SetIsTelemetryDisabled: (request) => void note(`no telemetry ${request[1] ?? 0}`),
  GuiReady: () => message(),
  Quit: () => void setTimeout(() => process.exit(0), 20),
}

/* ------------------------------ Its own socket ----------------------------- */

const token = randomUUID()
const server = createSecureServer(credentials)
server.on('stream', (stream, headers) => {
  const method = headers[':path'].replace('/grpc.Bridge/', '')
  const answer = { ':status': 200, 'content-type': 'application/grpc' }
  if (headers['server-token'] !== token) {
    return stream.respond({ ...answer, 'grpc-status': 16 }, { endStream: true })
  }
  if (method === 'RunEventStream') {
    stream.respond(answer)
    events = stream
    for (const bytes of queued.splice(0)) stream.write(bytes)
    // Nobody listens anymore: it quits, as Bridge does.
    stream.on('close', () => process.exit(0))
    return
  }
  const chunks = []
  stream.on('data', (chunk) => chunks.push(chunk))
  stream.on('end', () => {
    const bytes = CALLS[method](read(Buffer.concat(chunks).subarray(5))) ?? message()
    stream.respond(answer, { waitForTrailers: true })
    stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': 0 }))
    stream.end(framed(bytes))
  })
})
const socket = join(TMPDIR, 'bridge0001')
server.listen(socket, () => {
  const folder = join(XDG_CONFIG_HOME, 'protonmail', 'bridge-v3')
  mkdirSync(folder, { recursive: true })
  writeFileSync(
    join(folder, 'grpcServerConfig.json'),
    JSON.stringify({ port: 0, cert: state.cert, token, fileSocketPath: socket })
  )
  tell(1, [[14, []]])
  // Started by a test that ended before it got to talk to it.
  setTimeout(() => events ?? process.exit(1), 30_000).unref()
})
// Told by a test how far it is with bringing in someone's mailbox: "ada 0.25 90000", or "ada done".
process.on('SIGUSR1', () => {
  const [name, share, left] = readFileSync(join(XDG_DATA_HOME, 'bringing'), 'utf8').split(' ')
  const { id } = state.users.find((user) => user.name === name)
  if (share === 'done') return tell(8, [[8, [[1, id]]]])
  const double = Buffer.alloc(8)
  double.writeDoubleLE(Number(share))
  tell(8, [
    [
      9,
      [
        [1, id],
        [2, { double }],
        [4, Number(left)],
      ],
    ],
  ])
})
// Killed by a test, as if it had crashed.
process.on('SIGUSR2', () => process.exit(2))
