import type { AddressInfo } from 'node:net'
import tls from 'node:tls'
import { test } from '@japa/runner'
import { SMTPServer, type SMTPServerOptions } from 'smtp-server'
import { type MailServerError } from '#shared/mail/device/host'
import { SendUnknownError, checkSmtp, sendMail, stuffed } from '#shared/mail/device/smtp'
import { nodeHost, testCertificate } from '#tests/device_host'

const login = { user: 'ada', password: 'pä55' }
const raw = (text: string) => new TextEncoder().encode(text)
/** What kind of problem it ran into. */
const problem = async (work: Promise<unknown>) => {
  const error = await failed(work)
  return error?.kind
}
const failed = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: MailServerError) => error
  )

async function server(options: SMTPServerOptions = {}) {
  const received: { from: string; to: string[]; raw: string; user: string }[] = []
  const running = new SMTPServer({
    ...testCertificate,
    logger: false,
    authMethods: ['PLAIN', 'LOGIN', 'XOAUTH2'],
    onAuth(auth, _session, callback) {
      const right =
        auth.method === 'XOAUTH2'
          ? auth.accessToken === 'token'
          : auth.username === login.user && auth.password === login.password
      if (right) return callback(null, { user: `${auth.username} by ${auth.method}` })
      // Google and Microsoft say why in the middle of the exchange.
      if (auth.method === 'XOAUTH2') return callback(null, { data: { status: '401' } })
      callback(new Error('No'))
    },
    onRcptTo(address, _session, callback) {
      if (address.address.startsWith('nobody@')) return callback(new Error('No such user'))
      callback()
    },
    onData(stream, session, callback) {
      const chunks: Buffer[] = []
      stream.on('data', (chunk) => chunks.push(chunk))
      stream.on('end', () => {
        received.push({
          from: (session.envelope.mailFrom as { address: string }).address,
          to: session.envelope.rcptTo.map((to) => to.address),
          raw: Buffer.concat(chunks).toString(),
          user: String(session.user),
        })
        callback()
      })
    },
    ...options,
  })
  running.on('error', () => undefined)
  await new Promise<void>((resolve) => running.listen(0, '127.0.0.1', resolve))
  const { port } = running.server.address() as AddressInfo
  return {
    received,
    endpoint: { host: 'localhost', port, secure: Boolean(options.secure) },
    close: () => new Promise<void>((resolve) => running.close(() => resolve())),
  }
}

test.group('SMTP from a device', () => {
  const envelope = { from: 'ada@example.com', to: ['grace@example.org', 'bob@example.org'] }

  for (const secure of [true, false]) {
    test(`sends over ${secure ? 'TLS' : 'STARTTLS'}, by password or token`, async ({
      assert,
      cleanup,
    }) => {
      const mail = await server({ secure })
      cleanup(() => mail.close())
      const { host, opened } = nodeHost()
      const text = 'Subject: Dots\r\n\r\n.one\r\n..two\r\n.\r\nGrüße\r\n'
      await sendMail(host, mail.endpoint, login, envelope, raw(text))
      await sendMail(
        host,
        mail.endpoint,
        { user: 'ada', accessToken: 'token' },
        envelope,
        raw('Subject: x\r\n\r\nno line break at the end')
      )
      assert.deepEqual(mail.received[0], { ...envelope, raw: text, user: 'ada by PLAIN' })
      assert.equal(mail.received[1].user, 'ada by XOAUTH2')
      assert.equal(mail.received[1].raw, 'Subject: x\r\n\r\nno line break at the end\r\n')
      assert.notMatch(opened.map((socket) => socket.sent).join(''), /AUTH|ada@|MAIL FROM/)
    })
  }

  test('signs in with LOGIN where that’s all there is', async ({ assert, cleanup }) => {
    const mail = await server({ authMethods: ['LOGIN'] })
    cleanup(() => mail.close())
    await sendMail(nodeHost().host, mail.endpoint, login, envelope, raw('A: b\r\n\r\nHi\r\n'))
    assert.equal(mail.received[0].user, 'ada by LOGIN')
  })

  test('says why nothing was sent', async ({ assert, cleanup }) => {
    const mail = await server({ size: 1000 })
    cleanup(() => mail.close())
    const { host } = nodeHost()
    const send = (as: Parameters<typeof sendMail>[2], to: string[], text = 'A: b\r\n\r\nHi') =>
      failed(sendMail(host, mail.endpoint, as, { from: 'ada@example.com', to }, raw(text)))

    const byPassword = await send({ ...login, password: 'x' }, envelope.to)
    assert.equal(byPassword?.kind, 'auth')
    const byToken = await send({ user: 'ada', accessToken: 'x' }, envelope.to)
    assert.equal(byToken?.kind, 'auth')
    const unknown = await send(login, ['grace@example.org', 'nobody@example.org'])
    assert.deepInclude(unknown, { kind: 'said', said: 'No such user', status: 550 })
    const large = await send(login, envelope.to, 'x'.repeat(2000))
    assert.equal(large?.status, 552)
    // An address can't carry a command of its own.
    const sly = await send(login, ['a@b.example>\r\nRCPT TO:<c@d.example'])
    assert.equal(sly?.kind, 'said')
    assert.lengthOf(mail.received, 0)

    const open = await server({ hideSTARTTLS: true, disabledCommands: ['STARTTLS'] })
    cleanup(() => open.close())
    assert.equal(await problem(checkSmtp(host, open.endpoint, login)), 'tls')
    await checkSmtp(host, mail.endpoint, login)
  })

  test('says when it may have gone all the same', async ({ assert, cleanup }) => {
    // Takes the whole message, then drops the line before answering.
    const running = tls.createServer(testCertificate, (socket) => {
      let message = false
      socket.write('220 hi\r\n')
      socket.on('error', () => undefined)
      socket.on('data', (data) => {
        if (message) return void socket.destroy()
        message = data.toString().startsWith('DATA')
        socket.write(message ? '354 go on\r\n' : '250 ok\r\n')
      })
    })
    await new Promise<void>((resolve) => running.listen(0, '127.0.0.1', resolve))
    cleanup(() => void running.close())
    const { port } = running.address() as AddressInfo
    const error = await failed(
      sendMail(nodeHost().host, { host: 'localhost', port, secure: true }, null, envelope, raw('x'))
    )
    assert.instanceOf(error, SendUnknownError)
    assert.equal(error?.kind, 'closed')
  })

  test('dots at the start of a line are doubled', ({ assert }) => {
    const text = (value: string) => new TextDecoder().decode(stuffed(raw(value)))
    assert.equal(text('.a\r\nb.\r\n.\r\n'), '..a\r\nb.\r\n..\r\n.\r\n')
    assert.equal(text('a'), 'a\r\n.\r\n')
    assert.equal(text(''), '.\r\n')
  })
})
