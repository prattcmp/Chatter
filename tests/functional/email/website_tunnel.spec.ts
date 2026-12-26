import { createHash, randomBytes } from 'node:crypto'
import net, { type AddressInfo } from 'node:net'
import tls from 'node:tls'
import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { SMTPServer } from 'smtp-server'
import MailAccount from '#models/mail/mail_account'
import MailDevice from '#models/mail/mail_device'
import MailSeal from '#services/mail/mail_seal'
import { toB64 } from '#shared/e2ee/bytes'
import type { Host, Socket } from '#shared/mail/device/host'
import { runMailJob } from '#shared/mail/device/jobs'
import { Inlet, type OpenPipe, TUNNEL_PORTS, httpPipes } from '#shared/mail/tunnel/pipe'
import { type TlsLibrary, tunnelHost } from '#shared/mail/tunnel/tls_host'
import { type Certificate, certificate, pem } from '#tests/certificates'
import { call } from '#tests/e2ee_helpers'
import { freshMail, person } from '#tests/email_helpers'
import { overrideConfig } from '#tests/helpers'
import { rawMessage, startImapServer } from '#tests/imap'
import { Phone, chatterWith, leaked, secretMail } from '#tests/mail_phone'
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
  group.each.teardown(() => MailSeal.forgetBatches())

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

  async function ada(client: ApiClient) {
    const user = await person('ada@example.com', 'Ada Lovelace')
    await MailAccount.query().where('userId', user.id).delete()
    const phone = await Phone.create(client, user)
    await phone.turnOn(client)
    await call(client, user, null, 'post', '/api/mail/accounts', {
      emailAddress: 'ada@example.com',
      fetchedBy: 'devices',
    })
    const [account] = await MailAccount.query().where('userId', user.id)
    const given = await call(client, user, null, 'post', '/api/mail/device', { website: true })
    const { key } = given.body() as { key: string }
    const host = tunnelHost(trusting, httpPipes(origin, key))
    return { user, phone, account, key, host, chatter: chatterWith(client, key) }
  }

  for (const secure of [true, false]) {
    test(`over ${secure ? 'TLS' : 'STARTTLS'}: signs in, fetches and sends, and Chatter’s server can’t read any of it`, async ({
      client,
      assert,
      cleanup,
    }) => {
      const { phone, account, host, chatter } = await ada(client)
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
      const refused = await runMailJob(host, chatter, {}, { kind: 'check', access: wrong })
      assert.match(refused.result.problem!, /didn't accept the user name or password/)
      const checked = await runMailJob(host, chatter, {}, { kind: 'check', access })
      assert.isNull(checked.result.problem)

      const fetched = await runMailJob(
        host,
        chatter,
        {},
        {
          kind: 'sync',
          accountId: account.id,
          access,
          publicKey: phone.sealing.publicKey,
          hashKey: toB64(phone.sealing.hashKey),
          older: true,
        }
      )
      assert.deepInclude(fetched.result, { fetched: 2, problem: null })
      assert.deepEqual(await leaked(), [])

      // The server's part in sending is tested in device_outbox.spec.ts.
      const about = { request: async () => ({ status: 200, body: { ok: true } }) }
      const attempt = await runMailJob(
        host,
        { ...chatter, ...about },
        {},
        {
          kind: 'send',
          access,
          message: { id: 1, salt: 'x' },
          sentFolder: 'Sent',
          draft: {
            messageId: '<made-here@example.com>',
            from: { name: 'Ada', address: 'ada@example.com' },
            to: [{ name: '', address: 'grace@example.org' }],
            cc: [],
            bcc: [],
            subject: 'Going out',
            text: 'over the hills',
            html: '<p>over the hills</p>',
            inReplyTo: null,
            references: null,
            files: [],
          },
        }
      )
      assert.equal(attempt.result.state, 'sent')
      assert.lengthOf(sent, 1)
      assert.include(sent[0], 'Subject: Going out')
      assert.lengthOf(imap.contents('Sent'), 1)

      for (const line of [incoming.text(), outgoing.text()]) {
        assert.isNotEmpty(line)
        assert.notMatch(line, /testuser|testpass|nope|secret|oak|grace|ada@|Going out|hills/i)
        assert.notInclude(line, Buffer.from('\0testuser\0testpass').toString('base64'))
      }
    }).timeout(20_000)
  }

  const open = (key: string | null, to: object) =>
    fetch(`${origin}/api/mail/courier/tunnel`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...(key && { Authorization: `Bearer ${key}` }),
      },
      body: JSON.stringify(to),
    })

  test('only for the website’s page of someone signed in, to mail servers on the internet', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { user, key } = await ada(client)
    const server = net.createServer((socket) => void socket.on('error', () => undefined))
    const port = await listening(server)
    cleanup(() => stop(server))
    const to = { host: 'localhost', port }

    assert.equal(await status(open(null, to)), 401)
    const app = await call(client, user, null, 'post', '/api/mail/device', { renew: false })
    assert.equal(await status(open(app.body().key, to)), 401)
    // Not a mail server's port.
    assert.equal(await status(open(key, to)), 400)
    assert.equal(await status(open(key, { host: 'example.com', port: 443 })), 400)
    assert.equal(await status(open(key, { host: 'example.com/x', port: 993 })), 422)

    allow(port, cleanup)
    assert.equal(await status(open(key, to)), 200)
    const again = overrideConfig('email.privateServers', false)
    for (const host of ['localhost', '127.0.0.1', '10.0.0.1', '169.254.169.254', '::1']) {
      const reply = await open(key, { host, port })
      assert.deepEqual([reply.status, await reply.json()], [502, { problem: 'address' }], host)
    }
    again()

    cleanup(overrideConfig('email.website.imap', false))
    assert.equal(await status(open(key, to)), 404)
    const state = await call(client, user, null, 'get', '/api/mail/state')
    assert.isFalse(state.body().mail.website.imap)
  })

  test('a few connections each, which nobody else can use, and closed with the page', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { key, user } = await ada(client)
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
    for (let i = 0; i < 8; i++) ids.push(await idOf(open(key, to)))
    assert.equal(await status(open(key, to)), 429)

    const at = (id: string, by: string, init: RequestInit = {}) =>
      fetch(`${origin}/api/mail/courier/tunnel/${id}`, {
        ...init,
        headers: { Authorization: `Bearer ${by}` },
      })
    // Another tab of the same person is another page.
    const given = await call(client, user, null, 'post', '/api/mail/device', { website: true })
    assert.equal(await status(at(ids[0], given.body().key)), 404)
    assert.equal(await status(at(ids[0], given.body().key, { method: 'POST', body: 'x' })), 404)

    const page = new AbortController()
    const reply = await at(ids[0], key, { signal: page.signal })
    const reader = reply.body!.getReader()
    const { value } = await reader.read()
    assert.equal(Buffer.from(value!).toString(), 'hello')
    assert.equal(await status(at(ids[0], key)), 409)
    const big = Buffer.alloc(512 * 1024 + 1)
    assert.equal(await status(at(ids[0], key, { method: 'POST', body: big })), 413)

    const until = async (count: number) => {
      for (let i = 0; i < 50 && sockets.size !== count; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      assert.equal(sockets.size, count)
    }
    page.abort()
    await until(7)
    for (const id of ids.slice(1)) await at(id, key, { method: 'DELETE' })
    await until(0)
    assert.equal(await status(at(ids[1], key, { method: 'POST', body: 'x' })), 404)

    // Signed out everywhere: the page's key goes, and with it any way through.
    const again = await idOf(open(key, to))
    await MailDevice.query().delete()
    assert.equal(await status(at(again, key, { method: 'POST', body: 'x' })), 401)
    for (const socket of sockets) socket.destroy()
  })
})
