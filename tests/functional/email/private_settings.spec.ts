import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import MailAccount from '#models/mail/mail_account'
import MailResponder from '#models/mail/mail_responder'
import Message from '#models/mail/message'
import MailResponders from '#services/mail/mail_responders'
import type { Copied } from '#shared/mail/private/settings'
import { call } from '#tests/e2ee_helpers'
import { freshMail, person } from '#tests/email_helpers'
import { overrideConfig } from '#tests/helpers'
import { rawMessage, startImapServer } from '#tests/imap'
import { PrivateDevice, databaseText } from '#tests/private_mail'
import { startSmtpServer } from '#tests/smtp'

const later = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()

test.group('Settings of someone with Private mail', (group) => {
  freshMail(group)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.timeout(60_000)

  async function ada(client: ApiClient) {
    const user = await person('ada@example.com', 'Ada Lovelace')
    await MailAccount.query().where('userId', user.id).delete()
    const ask = (method: 'get' | 'post' | 'delete' | 'put', path: string, body: object = {}) =>
      call(client, user, null, method, `/api/mail/${path}`, body)
    return { user, ask, laptop: await PrivateDevice.open() }
  }

  test('they’re in the vault, until the server fetches a mailbox too, and go back after', async ({
    client,
    assert,
  }) => {
    const { user, ask, laptop } = await ada(client)
    const { settings } = laptop
    assert.equal(settings.home, 'vault')
    const label = settings.addLabel({ name: 'Oakwood', color: 'green' })
    const folder = settings.addFolder('Gardenia')
    settings.addTemplate({ name: 'Marzipan', subject: '', body: 'Thank you for the marzipan' })
    settings.trust('Trusted@example.org')
    settings.addRule({
      ...{ name: 'To the garden', match: 'all' },
      conditions: [{ field: 'from', op: 'contains', value: 'gardener' }],
      actions: [
        { type: 'label', labelId: label.id },
        { type: 'move', folder: 'custom', customFolderId: folder.id },
      ],
    })
    await laptop.sync()
    const words = ['Oakwood', 'Gardenia', 'arzipan', 'gardener', 'trusted@example.org']
    const before = await databaseText()
    for (const word of words) assert.notInclude(before, word)

    // The server has none of it to answer with.
    const state = await ask('get', 'state')
    assert.isFalse(state.body().mail.keepsMail)
    const nothing = await ask('get', 'settings')
    assert.deepEqual(nothing.body().labels, [])

    // An Always on mailbox: the server's rules need them.
    await MailAccount.create({ userId: user.id, emailAddress: 'work@example.com' })
    const moved = await ask('post', 'settings', settings.exported())
    moved.assertStatus(200)
    settings.renumberLabels(new Map(moved.body().labels))
    settings.home = 'server'
    const copied = async () => {
      const reply = await ask('get', 'settings')
      return reply.body() as Copied
    }
    const there = await copied()
    assert.equal(there.labels[0].name, 'Oakwood')
    assert.equal(there.templates[0].body, 'Thank you for the marzipan')
    assert.deepEqual(there.trustedSenders, ['trusted@example.org'])
    assert.deepEqual(there.rules[0].actions, [
      { type: 'label', labelId: there.labels[0].id },
      { type: 'move', folder: 'custom', customFolderId: there.folders[0].id },
    ])
    // Once more, as after an answer that was lost: nothing's there twice.
    await ask('post', 'settings', settings.exported())
    const { rules } = await copied()
    assert.lengthOf(rules, 1)
    const refused = await ask('delete', 'settings')
    refused.assertStatus(409)

    // The last such mailbox went, and its mail with it.
    await MailAccount.query().where('userId', user.id).delete()
    settings.mirror(there)
    settings.home = 'vault'
    const gone = await ask('delete', 'settings')
    gone.assertStatus(200)
    const after = await databaseText()
    for (const word of words) assert.notInclude(after, word)
    assert.equal(settings.labels()[0].name, 'Oakwood')
    assert.lengthOf(settings.rules(), 1)
    assert.lengthOf(settings.folders(), 1)
  })

  test('made Private: the server’s copies of a mailbox’s mail go with it, if that’s asked', async ({
    client,
    assert,
  }) => {
    const { user, ask } = await ada(client)
    const [work, home] = await MailAccount.createMany(
      ['work', 'home'].map((name) => ({ userId: user.id, emailAddress: `${name}@example.com` }))
    )
    const nobody = { to: [], cc: [], bcc: [], replyTo: [] }
    const text = { subject: 'Kept', textBody: 'x', snippet: 'x', date: DateTime.now() }
    const row = { userId: user.id, folder: 'inbox', source: 'imap', ...nobody, ...text } as const
    const at = { imapPath: 'INBOX', imapUid: 7 }
    await Message.create({ ...row, ...at, mailAccountId: work.id })
    await Message.create({ ...row, ...at, mailAccountId: home.id })
    // Nowhere but in Chatter: deleting it would lose it.
    const only = await Message.create({ ...row, subject: 'Only here', mailAccountId: work.id })
    await ask('delete', `accounts/${work.id}?copies=true`)
    const left = await Message.query().orderBy('id')
    assert.deepEqual(
      left.map((one) => [one.id === only.id, one.mailAccountId]),
      [
        [false, home.id],
        [true, null],
      ]
    )
    // Just removed, its messages stay.
    await ask('delete', `accounts/${home.id}`)
    assert.lengthOf(await Message.all(), 2)
  })

  test('a vacation reply for a Private mailbox: only once agreed, and only for its dates', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { ask } = await ada(client)
    const imap = await startImapServer([{ raw: rawMessage(1) }])
    cleanup(() => imap.close())
    const smtp = await startSmtpServer({ username: 'testuser', password: 'testpass' })
    cleanup(() => smtp.close())
    const login = { user: 'testuser', password: 'testpass' }
    const form = {
      address: 'ada@example.com',
      access: {
        incoming: { host: 'localhost', port: imap.port, secure: false, ...login },
        outgoing: { host: 'localhost', port: smtp.port, secure: false, ...login },
      },
      body: 'Away until Monday',
      startsAt: later(0),
      endsAt: later(3),
      agreed: true,
    }
    const make = (changes: object = {}) => ask('post', 'responders', { ...form, ...changes })
    for (const [changes, status] of [
      [{ agreed: undefined }, 422],
      [{ agreed: false }, 422],
      [{ endsAt: later(-1) }, 422],
      [{ endsAt: later(91) }, 422],
      [{ body: '' }, 422],
      [{ access: { ...form.access, incoming: { ...form.access.incoming, password: 'no' } } }, 502],
    ] as const) {
      const refused = await make(changes)
      assert.equal(refused.status(), status, JSON.stringify(changes))
    }
    assert.lengthOf(await MailResponder.all(), 0)

    const made = await make()
    made.assertStatus(201)
    assert.notInclude(JSON.stringify(made.body()), 'testpass')
    assert.notInclude(await databaseText(), 'testpass')

    const look = async () => {
      await db.from('mail_responders').update({ checked_at: null })
      return MailResponders.run()
    }
    // What was there already isn't answered.
    assert.deepEqual(await look(), [0])
    const lines = [
      ...['From: Grace <grace@example.org>', 'To: ada@example.com', 'Subject: The oak'],
      ...['Message-ID: <a1@example.org>', `Date: ${new Date().toUTCString()}`, '', 'dig there'],
    ]
    imap.deliver(lines.join('\r\n'))
    assert.deepEqual(await look(), [1])
    assert.deepEqual(await look(), [0])
    assert.lengthOf(smtp.received, 1)
    // Nothing of the mail stays, nor of who wrote it.
    const stored = await databaseText()
    for (const word of ['grace@example.org', 'The oak', 'dig there']) {
      assert.notInclude(stored, word)
    }

    // The last day is over.
    await MailResponders.run(DateTime.now().plus({ days: 4 }))
    assert.lengthOf(await MailResponder.all(), 0)

    const again = await make()
    await ask('delete', `responders/${again.body().responder.id}`)
    assert.lengthOf(await MailResponder.all(), 0)
  })
})
