import type { AddressInfo } from 'node:net'
import { test } from '@japa/runner'
// @ts-expect-error: no types for this test server
import hoodiecrow from 'hoodiecrow-imap'
import {
  ImapClient,
  decodeFolderName,
  encodeFolderName,
  parseAnswer,
  uidSet,
} from '#shared/mail/device/imap'
import { MailServerError, latin1 } from '#shared/mail/device/host'
import { nodeHost, testCertificate } from '#tests/device_host'

const raw = (n: number, body = `Hello ${n}`) =>
  `From: Grace <grace@example.org>\r\nSubject: Message ${n}\r\nMessage-ID: <m${n}@example.org>\r\n\r\n${body}`

const PLUGINS = ['ID', 'STARTTLS', 'LOGINDISABLED', 'SASL-IR', 'AUTH-PLAIN', 'XOAUTH2']
const MODERN = [...PLUGINS, 'SPECIAL-USE', 'MOVE', 'UIDPLUS', 'LITERALPLUS']
const login = { user: 'testuser', password: 'testpass' }

async function server(plugins: string[], options: object = {}) {
  const running = hoodiecrow({
    plugins,
    credentials: testCertificate,
    storage: {
      'INBOX': {
        messages: [{ raw: raw(1), flags: ['\\Seen'] }, { raw: raw(2) }, { raw: raw(3) }],
      },
      '': {
        separator: '/',
        folders: {
          'Sent Items': { 'special-use': '\\Sent' },
          'Entw&APw-rfe': {},
          'Old': {},
        },
      },
    },
    ...options,
  })
  await new Promise<void>((resolve) => running.listen(0, '127.0.0.1', resolve))
  const { port } = running.address() as AddressInfo
  return {
    endpoint: { host: 'localhost', port, secure: false },
    folder: (path: string) => running.getMailbox(path),
    close: () => new Promise<void>((resolve) => running.close(() => resolve())),
  }
}

test.group('IMAP from a device', () => {
  for (const [kind, plugins] of [
    ['a server with every extension', MODERN],
    ['a server with none', ['STARTTLS']],
  ] as const) {
    test(`reads, marks, moves, files and deletes on ${kind}`, async ({ assert, cleanup }) => {
      const mail = await server([...plugins])
      cleanup(() => mail.close())
      const { host, opened } = nodeHost()
      const client = await ImapClient.open(host, mail.endpoint, login)
      cleanup(() => client.close())
      // Nothing about the person goes out before the connection is encrypted.
      assert.notMatch(opened[0].sent, /LOGIN|AUTHENTICATE|testuser|testpass/)

      const folders = await client.list()
      assert.sameMembers(
        folders.map((folder) => folder.path),
        ['INBOX', 'Sent Items', 'Entwürfe', 'Old']
      )
      if (plugins.includes('SPECIAL-USE' as never)) {
        assert.equal(folders.find((folder) => folder.path === 'Sent Items')?.specialUse, '\\Sent')
      }

      const inbox = await client.openFolder('INBOX')
      assert.equal(inbox.exists, 3)
      assert.isAbove(inbox.uidValidity, 0)
      const uids = await client.search('UID 1:*')
      assert.lengthOf(uids, 3)
      assert.equal(inbox.uidNext, Math.max(...uids) + 1)
      const info = await client.info(uids)
      assert.deepEqual(
        info.map((item) => item.flags.has('\\Seen')),
        [true, false, false]
      )
      assert.equal(info[0].size, raw(1).length)
      assert.equal(latin1((await client.source(uids[1]))!), raw(2))
      assert.equal(latin1((await client.source(uids[1], 20))!), raw(2).slice(0, 20))
      // Reading it didn't mark it read.
      const [second] = await client.info([uids[1]])
      assert.isFalse(second.flags.has('\\Seen'))

      await client.flag('INBOX', uids, 'add', ['\\Flagged'])
      await client.flag('INBOX', [uids[0]], 'remove', ['\\Seen'])
      const marked = await client.info(uids)
      assert.isTrue(marked.every((item) => item.flags.has('\\Flagged')))
      assert.isFalse(marked[0].flags.has('\\Seen'))

      // Another mail app marked one as deleted: it's not ours to clear out.
      mail.folder('INBOX').messages[2].flags.push('\\Deleted')
      const there = await client.move('INBOX', uids[0], 'Entwürfe')
      if (plugins.includes('UIDPLUS' as never)) assert.isNumber(there)
      assert.lengthOf(mail.folder('Entw&APw-rfe').messages, 1)
      const left = mail.folder('INBOX').messages.map((m: { uid: number }) => m.uid)
      assert.include(left, uids[2])
      if (plugins.includes('UIDPLUS' as never)) assert.notInclude(left, uids[0])

      const filed = await client.append('Sent Items', new TextEncoder().encode(raw(9, 'Grüße')), [
        '\\Seen',
      ])
      if (plugins.includes('UIDPLUS' as never)) assert.isNumber(filed)
      await client.openFolder('Sent Items')
      const [sent] = await client.search('UID 1:*')
      assert.equal(new TextDecoder().decode((await client.source(sent))!), raw(9, 'Grüße'))
      await client.delete('Sent Items', sent)
      assert.lengthOf(mail.folder('Sent Items').messages, 0)

      await client.create('Reisen & Pläne')
      const after = await client.list()
      assert.include(
        after.map((folder) => folder.path),
        'Reisen & Pläne'
      )
      await client.logout()
    })
  }

  test('signs in with a token, and says when a sign-in is refused', async ({ assert, cleanup }) => {
    const mail = await server(MODERN)
    cleanup(() => mail.close())
    const { host } = nodeHost()
    const token = { user: 'testuser', accessToken: 'testtoken' }
    const client = await ImapClient.open(host, mail.endpoint, token)
    assert.lengthOf(await client.list(), 4)
    client.close()

    for (const wrong of [
      { user: 'testuser', password: 'nope' },
      { user: 'testuser', accessToken: 'nope' },
    ]) {
      const error = await ImapClient.open(host, mail.endpoint, wrong).then(
        () => null,
        (failed: MailServerError) => failed
      )
      assert.instanceOf(error, MailServerError)
      assert.equal(error!.kind, 'auth')
    }
  })

  test('never signs in where nothing encrypts the connection', async ({ assert, cleanup }) => {
    const mail = await server(['ID'])
    cleanup(() => mail.close())
    const { host, opened } = nodeHost()
    const error = await ImapClient.open(host, mail.endpoint, login).then(
      () => null,
      (failed: MailServerError) => failed
    )
    assert.equal(error?.kind, 'tls')
    assert.notInclude(opened[0].sent, 'testuser')

    // TLS from the first byte works too, but only with a certificate for that name.
    const secure = await server(['ID'], { secureConnection: true })
    cleanup(() => secure.close())
    const endpoint = { ...secure.endpoint, secure: true }
    const client = await ImapClient.open(host, endpoint, login)
    assert.lengthOf(await client.list(), 4)
    client.close()
  })

  test('says what’s wrong when there’s no server', async ({ assert }) => {
    const { host } = nodeHost()
    const error = await ImapClient.open(
      host,
      { host: '127.0.0.1', port: 1, secure: true },
      login
    ).then(
      () => null,
      (failed: MailServerError) => failed
    )
    assert.equal(error?.kind, 'refused')
  })

  test('folder names, UID sets and answers', ({ assert }) => {
    for (const [name, sent] of [
      ['Entwürfe', 'Entw&APw-rfe'],
      ['R&D', 'R&-D'],
      ['~peter/mail/台北/日本語', '~peter/mail/&U,BTFw-/&ZeVnLIqe-'],
      ['Sent 📤', 'Sent &2D3c5A-'],
    ]) {
      assert.equal(encodeFolderName(name), sent)
      assert.equal(decodeFolderName(sent), name)
    }
    assert.equal(uidSet([7, 1, 3, 2, 9, 8, 2]), '1:3,7:9')
    assert.equal(uidSet([]), '')

    const bytes = new Uint8Array([1, 2, 3])
    assert.deepEqual(parseAnswer(['3 FETCH (UID 7 FLAGS (\\Seen $a) BODY[] ', bytes, ' X NIL)']), [
      '3',
      'FETCH',
      ['UID', '7', 'FLAGS', ['\\Seen', '$a'], 'BODY[]', bytes, 'X', null],
    ])
    assert.deepEqual(parseAnswer(['LIST (\\HasNoChildren) "/" "a \\"b\\" (c"']), [
      'LIST',
      ['\\HasNoChildren'],
      { text: '/' },
      { text: 'a "b" (c' },
    ])
  })
})
