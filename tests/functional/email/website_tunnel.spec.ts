import { createHash, randomBytes } from 'node:crypto'
import net, { type AddressInfo } from 'node:net'
import tls from 'node:tls'
import { test } from '@japa/runner'
import { SMTPServer } from 'smtp-server'
import { fromB64 } from '#shared/e2ee/bytes'
import { signChallenge } from '#shared/e2ee/password'
import type { Host, Socket } from '#shared/mail/device/host'
import { runMailJob } from '#shared/mail/device/jobs'
import { keysToText } from '#shared/mail/vault/seal'
import { Inlet, type OpenPipe, TUNNEL_PORTS, httpPipes } from '#shared/mail/tunnel/pipe'
import { type TlsLibrary, tunnelHost } from '#shared/mail/tunnel/tls_host'
import { type Certificate, certificate, pem } from '#tests/certificates'
import { freshMail, person } from '#tests/email_helpers'
import { givePassword, overrideConfig, passwordKeys } from '#tests/helpers'
import { rawMessage, startImapServer } from '#tests/imap'
import { PrivateDevice, SECRETS, databaseText, secretMail } from '#tests/private_mail'
import { tlsLibrary } from '#tests/tls_library'

const NAME = 'mail.example.com'
const authority = certificate({ name: 'Test authority' })
/** The library as published, trusting the test's authority too. */
let trusting: TlsLibrary

/** Straight to a server on this machine, whatever name it's asked for. */
const directly =
  (port: number): OpenPipe =>
  async () => {
    const socket = net.connect(port, '127.0.0.1')
    const inlet = new Inlet()
    socket.on('data', (bytes) => inlet.push(new Uint8Array(bytes as Buffer)))
    socket.on('close', () => inlet.end())
    socket.on('error', () => undefined)
    await new Promise((resolve) => socket.once('connect', resolve))
    return {
      send: (bytes) => void socket.write(bytes.slice()),
      flushed: async () => undefined,
      listen: (heard, ended) => inlet.listen(heard, ended),
      close: () => void socket.destroy(),
    }
  }

const connections = new Map<net.Server, Set<net.Socket>>()
const stop = (server: net.Server) => {
  server.close()
  for (const socket of connections.get(server) ?? []) socket.destroy()
}
const listening = async (server: net.Server) => {
  const sockets = new Set<net.Socket>()
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  connections.set(server, sockets)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

/** A server that says back what it hears. */
async function echo(shown: Certificate, options: tls.TlsOptions = {}) {
  const heard: string[] = []
  const server = tls.createServer({ key: shown.keyPem, cert: shown.cert, ...options }, (socket) => {
    socket.on('error', () => undefined)
    socket.on('data', (data) => (heard.push(data.toString('latin1')), socket.write(data)))
  })
  server.on('tlsClientError', () => undefined)
  return { port: await listening(server), heard, close: () => stop(server) }
}

async function readAll(socket: Socket, length: number) {
  const parts: Uint8Array[] = []
  let size = 0
  while (size < length) {
    const part = await socket.read(20_000)
    if (!part) break
    parts.push(part)
    size += part.length
  }
  return Buffer.concat(parts)
}

const good = () => certificate({ name: NAME, by: authority, hosts: [NAME] })
const connect = (host: Host, name = NAME) =>
  host.connect({ host: name, port: 993, secure: true }, 10_000)

test.group('The website’s own encryption', (group) => {
  group.setup(async () => {
    trusting = await tlsLibrary(authority.der)
  })

  test('takes a server with a good certificate, over TLS 1.2 and 1.3', async ({
    assert,
    cleanup,
  }) => {
    for (const version of ['TLSv1.2', 'TLSv1.3'] as const) {
      const server = await echo(good(), { minVersion: version, maxVersion: version })
      cleanup(() => server.close())
      const socket = await connect(tunnelHost(trusting, directly(server.port)))
      await socket.write(Buffer.from('a password'))
      assert.equal(Buffer.from((await socket.read(5000))!).toString(), 'a password')
      socket.close()
    }
  })

  const other = certificate({ name: 'Another authority' })
  const inBetween = certificate({ name: NAME, by: authority, hosts: [NAME] })
  const fakes: Record<string, () => Certificate> = {
    'signed by itself': () => certificate({ name: NAME, hosts: [NAME] }),
    'for another name': () =>
      certificate({ name: NAME, by: authority, hosts: ['mail.example.org'] }),
    'for a name one level up': () =>
      certificate({ name: NAME, by: authority, hosts: ['example.com'] }),
    'that has expired': () =>
      certificate({ name: NAME, by: authority, hosts: [NAME], from: -90, to: -1 }),
    'that isn’t good yet': () =>
      certificate({ name: NAME, by: authority, hosts: [NAME], from: 1, to: 90 }),
    'from an authority nobody knows': () => certificate({ name: NAME, by: other, hosts: [NAME] }),
    'from someone calling themselves a known authority': () =>
      certificate({ name: NAME, by: certificate({ name: authority.name }), hosts: [NAME] }),
    'signed by a server that isn’t an authority': () => {
      const made = certificate({ name: 'made', by: inBetween, hosts: [NAME] })
      return { ...made, cert: made.cert + inBetween.cert }
    },
    'altered after it was signed': () => {
      const real = certificate({ name: NAME, by: authority, hosts: ['mail.example.org'] })
      const der = Buffer.from(real.der)
      der.write(NAME.padEnd(16, 'x'), der.indexOf('mail.example.org'), 'latin1')
      return { ...real, cert: pem(der) }
    },
  }
  for (const [what, make] of Object.entries(fakes)) {
    test(`turns away a certificate ${what}, before saying anything`, async ({
      assert,
      cleanup,
    }) => {
      const server = await echo(make())
      cleanup(() => server.close())
      const host = tunnelHost(trusting, directly(server.port))
      await assert.rejects(() => connect(host), /tls/)
      // With STARTTLS the same: see below for how it's asked for.
      const later = await host.connect({ host: NAME, port: 587, secure: false }, 10_000)
      await assert.rejects(() => later.startTls(), /tls/)
      assert.deepEqual(server.heard, [])
    })
  }

  test('as published, it doesn’t know the test’s authority', async ({ assert, cleanup }) => {
    const server = await echo(good())
    cleanup(() => server.close())
    const host = tunnelHost(await tlsLibrary(), directly(server.port))
    await assert.rejects(() => connect(host), /tls/)
  })

  test('an address as the server’s name needs a certificate for it', async ({
    assert,
    cleanup,
  }) => {
    const server = await echo(good())
    cleanup(() => server.close())
    const host = tunnelHost(trusting, directly(server.port))
    await assert.rejects(() => connect(host, '203.0.113.9'), /tls/)
  })

  test('nothing older than TLS 1.2', async ({ assert, cleanup }) => {
    const server = await echo(good(), {
      minVersion: 'TLSv1',
      maxVersion: 'TLSv1.1',
      ciphers: 'DEFAULT@SECLEVEL=0',
    })
    cleanup(() => server.close())
    await assert.rejects(() => connect(tunnelHost(trusting, directly(server.port))), /tls/)
  })

  test('large mail arrives whole, both ways, several at once', async ({ assert, cleanup }) => {
    const server = await echo(good())
    cleanup(() => server.close())
    const host = tunnelHost(trusting, directly(server.port))
    const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
    await Promise.all(
      [5_000_003, 1_000_000, 8192, 8193, 1].map(async (size) => {
        const socket = await connect(host)
        const mail = randomBytes(size)
        const [back] = await Promise.all([readAll(socket, size), socket.write(mail)])
        assert.equal(sha(back), sha(mail))
        socket.close()
      })
    )
  }).timeout(40_000)

  test('what’s said in the open is never taken for what was encrypted', async ({
    assert,
    cleanup,
  }) => {
    const shown = good()
    const context = tls.createSecureContext({ key: shown.keyPem, cert: shown.cert })
    let early = ''
    const server = net.createServer((socket) => {
      socket.on('error', () => undefined)
      socket.write('220 hi\r\n')
      socket.once('data', () => {
        socket.write(`220 go on\r\n${early}`)
        const secure = new tls.TLSSocket(socket, { isServer: true, secureContext: context })
        secure.on('error', () => undefined)
        secure.on('data', () => secure.write('real'))
      })
    })
    const port = await listening(server)
    cleanup(() => stop(server))
    const begin = async () => {
      const host = tunnelHost(trusting, directly(port))
      const socket = await host.connect({ host: NAME, port: 587, secure: false }, 10_000)
      assert.equal(Buffer.from((await socket.read(5000))!).toString(), '220 hi\r\n')
      await socket.write(Buffer.from('STARTTLS\r\n'))
      return socket
    }
    const socket = await begin()
    assert.equal(Buffer.from((await socket.read(5000))!).toString(), '220 go on\r\n')
    await socket.startTls()
    await socket.write(Buffer.from('x'))
    assert.equal(Buffer.from((await socket.read(5000))!).toString(), 'real')
    socket.close()

    // Someone in between slips something in behind the answer: read with it, or left waiting.
    early = '250 trust me\r\n'
    const tricked = await begin()
    await new Promise((resolve) => setTimeout(resolve, 100))
    await assert.rejects(() => tricked.startTls(), /tls/)
  })

  test('gives up on a server that never answers, and works on after that', async ({
    assert,
    cleanup,
  }) => {
    const silent = net.createServer((socket) => void socket.on('error', () => undefined).resume())
    const port = await listening(silent)
    cleanup(() => stop(silent))
    const endpoint = { host: NAME, port: 993, secure: true }
    const never = tunnelHost(trusting, directly(port)).connect(endpoint, 300)
    await assert.rejects(() => never, /timeout/)
    // The library had to let go of it by itself: nothing of it may turn up later.
    await new Promise((resolve) => setTimeout(resolve, 300))
    const server = await echo(good())
    cleanup(() => server.close())
    const socket = await connect(tunnelHost(trusting, directly(server.port)))
    await socket.write(Buffer.from('still here'))
    assert.equal(Buffer.from((await socket.read(5000))!).toString(), 'still here')
    socket.close()
  })

  test('says so when the connection is cut', async ({ assert, cleanup }) => {
    const shown = good()
    const server = tls.createServer({ key: shown.keyPem, cert: shown.cert }, (socket) => {
      socket.on('error', () => undefined)
      socket.once('data', () => socket.destroy())
    })
    const port = await listening(server)
    cleanup(() => stop(server))
    const socket = await connect(tunnelHost(trusting, directly(port)))
    await socket.write(Buffer.from('x'))
    assert.isNull(await socket.read(5000).catch(() => null))
    await assert.rejects(() => socket.write(Buffer.from('more')), /closed/)
  })
})

const status = async (reply: Promise<Response>) => {
  const { status: said } = await reply
  return said
}
const idOf = async (reply: Promise<Response>) => {
  const opened = await reply
  const { id } = (await opened.json()) as { id: string }
  return id
}

test.group('The website’s way to mail servers', (group) => {
  freshMail(group)
  group.setup(async () => {
    trusting ??= await tlsLibrary(authority.der)
  })
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  const shown = certificate({ name: 'localhost', by: authority, hosts: ['localhost'] })
  const shows = { key: Buffer.from(shown.keyPem), cert: Buffer.from(shown.cert) }
  const origin = `http://${process.env.HOST}:${process.env.PORT}`

  /** Test servers have ports of their own. */
  function allow(port: number, cleanup: (work: () => void) => void) {
    const ports = TUNNEL_PORTS as number[]
    ports.push(port)
    cleanup(() => void ports.splice(ports.indexOf(port), 1))
  }

  /** In front of a mail server: everything that Chatter's server passes along. */
  async function overheard(to: number, cleanup: (work: () => void) => void) {
    const parts: Buffer[] = []
    const server = net.createServer((near) => {
      const far = net.connect(to, '127.0.0.1')
      for (const [from, other] of [
        [near, far],
        [far, near],
      ]) {
        from.on('data', (data) => void parts.push(data as Buffer))
        from.on('error', () => undefined)
        from.on('close', () => other.destroy())
        from.pipe(other)
      }
    })
    const port = await listening(server)
    cleanup(() => stop(server))
    allow(port, cleanup)
    return { port, text: () => Buffer.concat(parts).toString('latin1') }
  }

  /** Signs in as the website would, and answers with what its requests carry then. */
  async function page(email: string) {
    const user = await givePassword(await person(email, 'Ada Lovelace'))
    let jar: Record<string, string> = {}
    const headers = () => ({
      'x-chatter-session': JSON.stringify(jar),
      ...(jar['XSRF-TOKEN'] && { 'x-xsrf-token': decodeURIComponent(jar['XSRF-TOKEN']) }),
    })
    const ask = async (method: string, path: string, body?: object) => {
      const reply = await fetch(origin + path, {
        method,
        headers: { 'Accept': 'application/json', 'Content-Type': 'application/json', ...headers() },
        body: body && JSON.stringify(body),
        redirect: 'manual',
      })
      jar = JSON.parse(reply.headers.get('x-chatter-session')!) as typeof jar
      return reply
    }
    await ask('GET', '/login')
    await ask('POST', '/login', { email })
    const step = (await ask('GET', '/login/password').then((reply) => reply.json())) as {
      challenge: { nonce: string }
    }
    const { signer } = await passwordKeys(email)
    const signature = signChallenge(signer, 'login', email, fromB64(step.challenge.nonce))
    await ask('POST', '/login/password', { signature })
    return { user, ask, headers: headers() }
  }

  const ada = async () => {
    const { user, ask, headers } = await page('ada@example.com')
    return { user, ask, headers, host: tunnelHost(trusting, httpPipes(origin, headers)) }
  }

  for (const secure of [true, false]) {
    test(`over ${secure ? 'TLS' : 'STARTTLS'}: signs in, fetches and sends, and Chatter’s server can’t read any of it`, async ({
      assert,
      cleanup,
    }) => {
      const { host } = await ada()
      const device = await PrivateDevice.open()
      const imap = await startImapServer(
        [{ raw: secretMail() }, { raw: rawMessage(1) }],
        { Sent: { specialUse: '\\Sent' } },
        { tls: true, secure, certificate: shows }
      )
      cleanup(() => void imap.close())
      const sent: string[] = []
      const smtp = new SMTPServer({
        ...shows,
        secure,
        logger: false,
        onAuth: ({ username, password }, _session, done) =>
          password === 'testpass' ? done(null, { user: username }) : done(new Error('No')),
        onData(stream, _session, done) {
          let raw = ''
          stream.on('data', (part) => (raw += part))
          stream.on('end', () => (sent.push(raw), done()))
        },
      })
      smtp.on('error', () => undefined)
      smtp.listen(0, '127.0.0.1')
      await new Promise((resolve) => smtp.server.once('listening', resolve))
      cleanup(() => void smtp.close(() => undefined))
      const incoming = await overheard(imap.port, cleanup)
      const outgoing = await overheard((smtp.server.address() as AddressInfo).port, cleanup)
      const access = {
        incoming: { host: 'localhost', port: incoming.port, secure },
        outgoing: { host: 'localhost', port: outgoing.port, secure },
        login: { user: 'testuser', password: 'testpass' },
      }
      const wrong = { ...access, login: { user: 'testuser', password: 'nope' } }
      const vault = async () => device.vault
      const refused = await runMailJob(host, vault, {}, { kind: 'check', access: wrong })
      assert.match(refused.result.problem!, /didn't accept the user name or password/)
      const checked = await runMailJob(host, vault, {}, { kind: 'check', access })
      assert.isNull(checked.result.problem)

      const mailbox = device.settings.addMailbox('ada@example.com', 'imap', {})
      const turn = async () => {
        const { result } = await runMailJob(
          host,
          vault,
          {},
          {
            kind: 'turn',
            mailbox: device.vault.nameOf(mailbox)!,
            access,
            vault: keysToText(device.keys),
            older: true,
          }
        )
        return result
      }
      assert.deepInclude(await turn(), { fetched: 2, problem: null })
      assert.sameMembers(device.subjects('inbox'), ['Quarterly secret', 'Outside message 1'])

      const draft = await device.writing.create({
        ...{ from: mailbox, to: 'grace@example.org', subject: 'Going out' },
        html: '<p>over the hills</p>',
      })
      await device.writing.send(draft.id, {})
      const outcome = await turn()
      assert.deepEqual(
        outcome.sent.map(({ state }) => state),
        ['sent']
      )
      assert.lengthOf(sent, 1)
      assert.include(sent[0], 'Subject: Going out')
      assert.lengthOf(imap.contents('Sent'), 1)

      for (const line of [incoming.text(), outgoing.text()]) {
        assert.isNotEmpty(line)
        // Whole phrases: a short word ("oak") turns up in random-looking bytes now and then.
        assert.notMatch(
          line,
          /testuser|testpass|Quarterly secret|under the oak|grace@example|ada@example|Going out|over the hills/i
        )
        assert.notInclude(line, Buffer.from('\0testuser\0testpass').toString('base64'))
      }
      const kept = await databaseText()
      const known = SECRETS.filter((word) => kept.includes(word))
      assert.deepEqual(
        known,
        ['ada@example.com'].filter((word) => SECRETS.includes(word))
      )
    }).timeout(20_000)
  }

  const open = (headers: Record<string, string>, to: object) =>
    fetch(`${origin}/api/mail/tunnel`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...headers,
      },
      body: JSON.stringify(to),
    })

  test('only for someone signed in, to mail servers on the internet', async ({
    assert,
    cleanup,
  }) => {
    const { headers, ask } = await ada()
    const server = net.createServer((socket) => void socket.on('error', () => undefined))
    const port = await listening(server)
    cleanup(() => stop(server))
    const to = { host: 'localhost', port }

    // Another website can't have someone's browser do it: it has no token to show.
    const bare = { 'x-chatter-session': headers['x-chatter-session'] }
    assert.equal(await status(open(bare, to)), 403)
    const nobody = await fetch(`${origin}/api/mail/tunnel/x`, {
      headers: { Accept: 'application/json' },
    })
    assert.equal(nobody.status, 401)
    // Not a mail server's port.
    assert.equal(await status(open(headers, to)), 400)
    assert.equal(await status(open(headers, { host: 'example.com', port: 443 })), 400)
    assert.equal(await status(open(headers, { host: 'example.com/x', port: 993 })), 422)

    allow(port, cleanup)
    assert.equal(await status(open(headers, to)), 200)
    const again = overrideConfig('email.privateServers', false)
    for (const host of ['localhost', '127.0.0.1', '10.0.0.1', '169.254.169.254', '::1']) {
      const reply = await open(headers, { host, port })
      assert.deepEqual([reply.status, await reply.json()], [502, { problem: 'address' }], host)
    }
    again()

    cleanup(overrideConfig('email.website.imap', false))
    assert.equal(await status(open(headers, to)), 404)
    const state = (await ask('GET', '/api/mail/state').then((reply) => reply.json())) as {
      mail: { website: { imap: boolean } }
    }
    assert.isFalse(state.mail.website.imap)
  })

  test('a few connections each, which nobody else can use, and closed with the page', async ({
    assert,
    cleanup,
  }) => {
    const { headers } = await ada()
    const bob = await page('bob@example.com')
    const sockets = new Set<net.Socket>()
    const server = net.createServer((socket) => {
      sockets.add(socket)
      socket.on('error', () => undefined)
      socket.on('close', () => sockets.delete(socket))
      socket.write('hello')
    })
    const port = await listening(server)
    cleanup(() => stop(server))
    allow(port, cleanup)
    const to = { host: 'localhost', port }
    const ids: string[] = []
    for (let i = 0; i < 8; i++) ids.push(await idOf(open(headers, to)))
    assert.equal(await status(open(headers, to)), 429)

    const at = (id: string, by: Record<string, string>, init: RequestInit = {}) =>
      fetch(`${origin}/api/mail/tunnel/${id}`, {
        ...init,
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/octet-stream',
          ...by,
        },
      })
    assert.equal(await status(at(ids[0], bob.headers)), 404)
    assert.equal(await status(at(ids[0], bob.headers, { method: 'POST', body: 'x' })), 404)

    const left = new AbortController()
    const reply = await at(ids[0], headers, { signal: left.signal })
    const reader = reply.body!.getReader()
    const { value } = await reader.read()
    assert.equal(Buffer.from(value!).toString(), 'hello')
    assert.equal(await status(at(ids[0], headers)), 409)
    const big = Buffer.alloc(512 * 1024 + 1)
    assert.equal(await status(at(ids[0], headers, { method: 'POST', body: big })), 413)

    const until = async (count: number) => {
      for (let i = 0; i < 50 && sockets.size !== count; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      assert.equal(sockets.size, count)
    }
    left.abort()
    await until(7)
    for (const id of ids.slice(1)) await at(id, headers, { method: 'DELETE' })
    await until(0)
    assert.equal(await status(at(ids[1], headers, { method: 'POST', body: 'x' })), 404)

    for (const socket of sockets) socket.destroy()
  })
})
