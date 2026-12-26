import { test } from '@japa/runner'
import Message from '#models/mail/message'
import { drainBackground } from '#services/mail/background'
import { freshMail, localUser } from '#tests/email_helpers'
import { rawMessage, startImapServer } from '#tests/imap'
import { startSmtpServer } from '#tests/smtp'
import { overrideConfig } from '#tests/helpers'
import MailQuota from '#services/mail/mail_quota'

/** Adds a mail account synced with the local IMAP server. */
async function connect(client: any, port: number, extra: Record<string, unknown> = {}) {
  const response = await client
    .post('/api/mail/accounts')
    .json({
      emailAddress: 'ada@example.com',
      imapHost: '127.0.0.1',
      imapPort: port,
      imapSecure: false,
      imapUsername: 'testuser',
      imapPassword: 'testpass',
      ...extra,
    })
    .withCsrfToken()
  response.assertStatus(201)
  return response.body().account
}

test.group('Syncing with an IMAP server', (group) => {
  freshMail(group)

  test('new mail comes into the Inbox, once', async ({ client, assert, cleanup }) => {
    const user = await localUser({ account: false })
    const imap = await startImapServer([
      { raw: rawMessage(1), flags: ['\\Seen'] },
      { raw: rawMessage(2), flags: ['\\Flagged'] },
    ])
    cleanup(() => imap.close())
    await connect(client, imap.port)

    const first = await client.post('/api/mail/sync').withCsrfToken()
    first.assertStatus(200)
    first.assertBodyContains({ fetched: 2, error: null, configured: true })

    const stored = await Message.query().where('userId', user.id).orderBy('imapUid')
    assert.deepEqual(
      stored.map((m) => [m.folder, m.subject, m.fromAddress, m.isRead, m.isStarred, m.source]),
      [
        ['inbox', 'Outside message 1', 'sender1@example.org', true, false, 'imap'],
        ['inbox', 'Outside message 2', 'sender2@example.org', false, true, 'imap'],
      ]
    )

    const again = await client.post('/api/mail/sync').withCsrfToken()
    again.assertBodyContains({ fetched: 0 })

    imap.deliver(rawMessage(3))
    const third = await client.post('/api/mail/sync').withCsrfToken()
    third.assertBodyContains({ fetched: 1 })
    assert.lengthOf(await Message.query().where('userId', user.id), 3)

    const state = await client.get('/api/mail/state')
    state.assertBodyContains({ mail: { canFetch: true } })
  })

  test('synced mail stops at the cap, newest first, and goes further back once there’s room', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    const size = Buffer.byteLength(rawMessage(1))
    // Room for two messages, not three.
    cleanup(overrideConfig('chatter.storage.mailSyncMaxBytes', size * 2 + size / 2))
    const imap = await startImapServer([
      { raw: rawMessage(1) },
      { raw: rawMessage(2) },
      { raw: rawMessage(3) },
    ])
    cleanup(() => imap.close())
    await connect(client, imap.port)

    // The newest two: mail comes in newest first.
    const first = await client.post('/api/mail/sync').withCsrfToken()
    first.assertBodyContains({ fetched: 2 })
    assert.match(first.body().error, /synced mail and yours is full/)
    const subjects = async () => {
      const stored = await Message.query().where('userId', user.id).orderBy('imapUid')
      return stored.map((m) => m.subject)
    }
    assert.deepEqual(await subjects(), ['Outside message 2', 'Outside message 3'])
    assert.equal(await MailQuota.used(user.id), size * 2)

    // Still full: nothing more.
    const again = await client.post('/api/mail/sync').withCsrfToken()
    again.assertBodyContains({ fetched: 0 })

    // Deleting one here makes room for the next older one.
    const newest = await Message.query().where('subject', 'Outside message 3').firstOrFail()
    await newest.delete()
    const after = await client.post('/api/mail/sync').withCsrfToken()
    after.assertBodyContains({ fetched: 1, error: null })
    assert.deepEqual(await subjects(), ['Outside message 1', 'Outside message 2'])
  })

  test('the desktop app’s local engine has no cap', async ({ assert, cleanup }) => {
    cleanup(overrideConfig('local_mail.enabled', true))
    assert.equal(MailQuota.limit, Number.POSITIVE_INFINITY)
  })

  test('the server’s other folders sync into the matching ones', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    const imap = await startImapServer([], {
      'Sent Items': { messages: [{ raw: rawMessage(10), flags: ['\\Seen'] }] },
      'Archive': { specialUse: '\\Archive', messages: [{ raw: rawMessage(11) }] },
      'Spam': { messages: [{ raw: rawMessage(12) }] },
    })
    cleanup(() => imap.close())
    await connect(client, imap.port)
    await client.post('/api/mail/sync').withCsrfToken()

    const stored = await Message.query().where('userId', user.id).orderBy('subject')
    assert.deepEqual(
      stored.map((m) => [m.subject, m.folder, m.imapPath]),
      [
        ['Outside message 10', 'sent', 'Sent Items'],
        ['Outside message 11', 'archive', 'Archive'],
        ['Outside message 12', 'junk', 'Spam'],
      ]
    )
  })

  test('changes made in Chatter are made on the server', async ({ client, assert, cleanup }) => {
    await localUser({ account: false })
    const imap = await startImapServer([{ raw: rawMessage(1) }, { raw: rawMessage(2) }], {
      Archive: { specialUse: '\\Archive' },
      Trash: { specialUse: '\\Trash' },
    })
    cleanup(() => imap.close())
    await connect(client, imap.port)
    await client.post('/api/mail/sync').withCsrfToken()
    const [one, two] = await Message.query().where('folder', 'inbox').orderBy('imapUid')

    // Reading and starring.
    await client.get(`/api/mail/messages/${one.id}`)
    await client.patch(`/api/mail/messages/${one.id}`).json({ isStarred: true }).withCsrfToken()
    await drainBackground()
    const inbox = imap.contents('INBOX')
    assert.sameMembers(inbox.find((m: any) => m.subject === 'Outside message 1')!.flags, [
      '\\Seen',
      '\\Flagged',
    ])

    // Moving.
    await client.patch(`/api/mail/messages/${two.id}`).json({ folder: 'archive' }).withCsrfToken()
    await drainBackground()
    assert.deepEqual(
      imap.contents('Archive').map((m: any) => m.subject),
      ['Outside message 2']
    )
    assert.notInclude(
      imap.contents('INBOX').map((m: any) => m.subject),
      'Outside message 2'
    )
    // Synced again: still one copy, in Archive.
    await client.post('/api/mail/sync').withCsrfToken()
    const copies = await Message.query().where('subject', 'Outside message 2')
    assert.deepEqual(
      copies.map((m) => m.folder),
      ['archive']
    )
  })

  test('flag colors go both ways, as Apple Mail keeps them', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    // Purple in Apple Mail: flagged, with bits 0 and 2.
    const imap = await startImapServer([
      { raw: rawMessage(1), flags: ['\\Flagged', '$MailFlagBit0', '$MailFlagBit2'] },
      { raw: rawMessage(2) },
    ])
    cleanup(() => imap.close())
    await connect(client, imap.port)
    await client.post('/api/mail/sync').withCsrfToken()
    const [one, two] = await Message.query().where('folder', 'inbox').orderBy('imapUid')
    assert.equal(one.flagColor, 'purple')

    await client.patch(`/api/mail/messages/${two.id}`).json({ flagColor: 'green' }).withCsrfToken()
    await drainBackground()
    const flags = imap.contents('INBOX').find((m: any) => m.subject === 'Outside message 2')!.flags
    assert.sameMembers(flags, ['\\Flagged', '$MailFlagBit0', '$MailFlagBit1'])

    await client.patch(`/api/mail/messages/${two.id}`).json({ flagColor: null }).withCsrfToken()
    await drainBackground()
    assert.deepEqual(
      imap.contents('INBOX').find((m: any) => m.subject === 'Outside message 2')!.flags,
      []
    )
  })

  test('the server’s own folders become folders here, both ways', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    const imap = await startImapServer([{ raw: rawMessage(1) }, { raw: rawMessage(2) }], {
      Receipts: { messages: [{ raw: rawMessage(3) }] },
      Archive: { specialUse: '\\Archive' },
    })
    cleanup(() => imap.close())
    await connect(client, imap.port)
    await client.post('/api/mail/sync').withCsrfToken()

    // The server's Receipts folder is a folder here, with its message.
    const folders = await client.get('/api/mail/custom-folders')
    const receipts = folders.body().folders.find((f: any) => f.name === 'Receipts')
    assert.include(receipts, { total: 1 })
    const inReceipts = await client
      .get('/api/mail/messages')
      .qs({ folder: 'custom', customFolder: receipts.id })
    assert.deepEqual(
      inReceipts.body().messages.map((m: any) => m.subject),
      ['Outside message 3']
    )

    // A new folder made in Chatter is made on the server when a message goes into it.
    const created = await client
      .post('/api/mail/custom-folders')
      .json({ name: 'Projects' })
      .withCsrfToken()
    const projects = created.body().folder
    const one = await Message.query().where('subject', 'Outside message 1').firstOrFail()
    await client
      .patch(`/api/mail/messages/${one.id}`)
      .json({ folder: 'custom', customFolderId: projects.id })
      .withCsrfToken()
    await drainBackground()
    assert.deepEqual(
      imap.contents('Projects').map((m: any) => m.subject),
      ['Outside message 1']
    )
    assert.notInclude(
      imap.contents('INBOX').map((m: any) => m.subject),
      'Outside message 1'
    )
    // Synced again: still one copy, in Projects.
    await client.post('/api/mail/sync').withCsrfToken()
    const copies = await Message.query().where('subject', 'Outside message 1')
    assert.deepEqual(
      copies.map((m) => [m.folder, m.customFolderId]),
      [['custom', projects.id]]
    )

    // Deleted in Chatter: its mail goes to Archive, and sync doesn't bring the folder back.
    await client.delete(`/api/mail/custom-folders/${receipts.id}`).withCsrfToken()
    await drainBackground()
    assert.deepEqual(
      imap.contents('Archive').map((m: any) => m.subject),
      ['Outside message 3']
    )
    await client.post('/api/mail/sync').withCsrfToken()
    const after = await client.get('/api/mail/custom-folders')
    assert.deepEqual(
      after.body().folders.map((f: any) => f.name),
      ['Projects']
    )
  })

  test('changes made by another app come here', async ({ client, assert, cleanup }) => {
    await localUser({ account: false })
    const imap = await startImapServer([{ raw: rawMessage(1) }, { raw: rawMessage(2) }])
    cleanup(() => imap.close())
    await connect(client, imap.port)
    await client.post('/api/mail/sync').withCsrfToken()

    imap.remove('INBOX', 'Outside message 2')
    await client.post('/api/mail/sync').withCsrfToken()
    const left = await Message.query().where('folder', 'inbox')
    assert.deepEqual(
      left.map((m) => m.subject),
      ['Outside message 1']
    )
  })

  test('mail sent from the account gets a copy in its Sent folder', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    const imap = await startImapServer([], { Sent: { specialUse: '\\Sent' } })
    const smtp = await startSmtpServer()
    cleanup(() => imap.close())
    cleanup(() => smtp.close())
    await connect(client, imap.port, { smtpHost: '127.0.0.1', smtpPort: smtp.port })
    await client.post('/api/mail/sync').withCsrfToken()

    const draft = await client.post('/api/mail/drafts').json({}).withCsrfToken()
    const sent = await client
      .post(`/api/mail/drafts/${draft.body().message.id}/send`)
      .json({ to: 'bob@example.org', subject: 'Copied to Sent' })
      .withCsrfToken()
    sent.assertStatus(200)
    await drainBackground()
    assert.deepEqual(
      imap.contents('Sent').map((m: any) => m.subject),
      ['Copied to Sent']
    )

    // Syncing doesn't bring it in twice.
    await client.post('/api/mail/sync').withCsrfToken()
    assert.lengthOf(await Message.query().where('subject', 'Copied to Sent'), 1)
  })

  test('a refused login is reported on the account', async ({ client, assert, cleanup }) => {
    await localUser({ account: false })
    const imap = await startImapServer([{ raw: rawMessage(1) }])
    cleanup(() => imap.close())
    const account = await connect(client, imap.port, { imapPassword: 'wrong' })

    const response = await client.post(`/api/mail/accounts/${account.id}/sync`).withCsrfToken()
    response.assertStatus(502)
    assert.include(response.body().error, "Couldn't sync")
    const accounts = await client.get('/api/mail/accounts')
    assert.isString(accounts.body().accounts[0].lastSyncError)
  })

  test('without an IMAP server there is nothing to sync', async ({ client }) => {
    await localUser({ account: false })
    const response = await client.post('/api/mail/sync').withCsrfToken()
    response.assertStatus(200)
    response.assertBodyContains({ fetched: 0, configured: false })
  })
})
