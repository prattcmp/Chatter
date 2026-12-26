import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import db from '@adonisjs/lucid/services/db'
import MailAccount from '#models/mail/mail_account'
import MailDevice from '#models/mail/mail_device'
import Message from '#models/mail/message'
import Rule from '#models/mail/rule'
import { drainBackground } from '#services/mail/background'
import MailDeviceService from '#services/mail/mail_device_service'
import MailSeal from '#services/mail/mail_seal'
import { GmailApi, GraphApi } from '#shared/mail/device/provider_api'
import { Sealer } from '#shared/mail/device/seal_message'
import { syncMailbox } from '#shared/mail/device/sync'
import { sendThrough, syncInbox } from '#shared/mail/device/website_sync'
import { nodeHost } from '#tests/device_host'
import { call } from '#tests/e2ee_helpers'
import { freshMail, person } from '#tests/email_helpers'
import { overrideConfig } from '#tests/helpers'
import { rawMessage, startImapServer } from '#tests/imap'
import { Phone, chatterWith, deviceKey, leaked, secretMail } from '#tests/mail_phone'
import { ProviderMailbox } from '#tests/provider_services'

const draft = {
  messageId: '<made-here@example.com>',
  from: { name: 'Ada', address: 'ada@example.com' },
  to: [{ name: 'Grace Hopper', address: 'grace@example.org' }],
  cc: [],
  bcc: [{ name: '', address: 'hidden@example.org' }],
  subject: 'Quarterly secret',
  text: 'the treasure is under the oak',
  html: '<p>the treasure is under the oak</p>',
  inReplyTo: null,
  references: null,
  files: [],
}

test.group('Private mailboxes on the website', (group) => {
  freshMail(group)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.teardown(() => MailSeal.forgetBatches())

  /** Ada's browser, signed in at the provider. */
  async function ada(client: ApiClient, provider: 'google' | 'microsoft' = 'google') {
    const user = await person('ada@example.com', 'Ada Lovelace')
    await MailAccount.query().where('userId', user.id).delete()
    const phone = await Phone.create(client, user)
    await phone.turnOn(client)
    await call(client, user, null, 'post', '/api/mail/accounts', {
      emailAddress: 'ada@example.com',
      provider,
      fetchedBy: 'devices',
    })
    const [account] = await MailAccount.query().where('userId', user.id)
    const given = await call(client, user, null, 'post', '/api/mail/device', { website: true })
    given.assertStatus(200)
    const { key } = given.body()
    const chatter = chatterWith(client, key)
    const there = new ProviderMailbox()
    const service = () =>
      provider === 'google'
        ? new GmailApi('good-token', there.gmail)
        : new GraphApi('good-token', there.graph)
    const messageIdOf = async (id: number) => {
      const path = `/api/mail/messages/${id}?peek=1`
      const reply = await call(client, user, null, 'get', path)
      const { messageId } = await phone.open(reply.body().message)
      return messageId
    }
    const decode = nodeHost().host.decode
    const sync = (by = chatter) =>
      syncInbox(service(), by, phone.sealing, { accountId: account.id, messageIdOf, decode })
    const list = async (folder: string) => {
      const reply = await call(client, user, null, 'get', `/api/mail/messages?folder=${folder}`)
      const messages = reply.body().messages as any[]
      return Promise.all(
        messages.map(async (m) => ({
          id: m.id as number,
          isRead: m.isRead as boolean,
          isStarred: m.isStarred as boolean,
          subject: await phone.listedAs(m),
        }))
      )
    }
    const change = (id: number, body: object) =>
      call(client, user, null, 'patch', `/api/mail/messages/${id}`, body)
    return { user, phone, account, key, chatter, there, service, sync, list, change }
  }

  for (const provider of ['google', 'microsoft'] as const) {
    test(`${provider}: the page brings new mail in, sealed, and only once`, async ({
      client,
      assert,
    }) => {
      const { there, sync, list, phone, account, key } = await ada(client, provider)
      there.deliver(rawMessage(1), { at: Date.now() - 86_400_000, labels: ['INBOX'] })
      there.deliver(secretMail())
      assert.deepEqual(await sync(), { fetched: 2, busy: false, more: false, problem: null })
      await drainBackground()
      assert.deepEqual(await leaked(), [])
      const inbox = await list('inbox')
      const secret = inbox.find(({ subject }) => subject === 'Quarterly secret')!
      assert.isFalse(secret.isRead)
      assert.isTrue(inbox.find(({ subject }) => subject === 'Outside message 1')!.isRead)
      const opened = await phone.open(await phone.show(client, secret.id))
      assert.include(opened.html, '<b>under the oak</b>')
      assert.equal(opened.files[0].filename, 'map-of-the-garden.txt')
      // Neither the token nor anything of the sign-in reaches the server.
      const stored = JSON.stringify(await MailAccount.query().where('id', account.id))
      assert.notInclude(stored, 'good-token')

      const again = await sync()
      assert.equal(again.fetched, 0)
      assert.lengthOf(await Message.all(), 2)
      // The page's key is no phone's.
      const ready = await client.get('/api/mail/ready').header('authorization', `Bearer ${key}`)
      ready.assertStatus(401)
      assert.lengthOf(await MailDeviceService.owners(), 0)
    })

    test(`${provider}: read, flagged and moved, in Chatter and there`, async ({
      client,
      assert,
    }) => {
      const { there, sync, list, change } = await ada(client, provider)
      for (const n of [1, 2, 3]) there.deliver(rawMessage(n))
      await sync()
      const inbox = await list('inbox')
      const id = (n: number) => inbox.find((m) => m.subject === `Outside message ${n}`)!.id
      const labels = (n: number) => there.byMessageId(`<outside-${n}@example.org>`)!.labels

      await change(id(1), { isRead: true, isStarred: true })
      await change(id(2), { folder: 'archive' })
      // Meanwhile, in another mail app.
      labels(3).delete('UNREAD')
      labels(3).add('STARRED')
      await drainBackground()
      await sync()

      assert.isFalse(labels(1).has('UNREAD'))
      assert.isTrue(labels(1).has('STARRED'))
      assert.isFalse(labels(2).has('INBOX'))
      assert.isTrue(labels(2).has('UNREAD'))
      const now = await list('inbox')
      assert.deepInclude(
        now.find((m) => m.id === id(3))!,
        { isRead: true, isStarred: true }
      )
      assert.lengthOf(now, 2)
      assert.lengthOf(await db.from('mail_changes'), 0)
      await sync()
      assert.lengthOf(await Message.all(), 3)
    })
  }

  test('rules run on what’s new, not on what was there before', async ({ client, assert }) => {
    const { there, sync, list, user } = await ada(client)
    await Rule.create({
      userId: user.id,
      name: 'All of it',
      enabled: true,
      match: 'all',
      conditions: [{ field: 'subject', op: 'contains', value: 'message' }],
      actions: [{ type: 'move', folder: 'archive' }],
      stopProcessing: false,
      position: 1,
    })
    there.deliver(rawMessage(1), { at: Date.now() - 86_400_000 })
    there.deliver(rawMessage(2), { at: Date.now() + 1000 })
    await sync()
    await drainBackground()
    assert.lengthOf(await list('inbox'), 1)
    const [archived] = await list('archive')
    assert.equal(archived.subject, 'Outside message 2')
    // It goes there at Gmail, too.
    await sync()
    assert.isFalse(there.byMessageId('<outside-2@example.org>')!.labels.has('INBOX'))
  })

  test('an app that looks later finds the same messages, and what’s still to do to them', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { there, sync, list, change, user, account, phone } = await ada(client)
    there.deliver(rawMessage(1))
    there.deliver(rawMessage(2))
    await sync()
    const inbox = await list('inbox')
    const first = inbox.find((m) => m.subject === 'Outside message 1')!
    await change(first.id, { folder: 'archive' })
    await drainBackground()

    const imap = await startImapServer(
      [{ raw: rawMessage(1) }, { raw: rawMessage(2) }],
      { Archive: { specialUse: '\\Archive' } },
      { tls: true }
    )
    cleanup(() => imap.close())
    const app = chatterWith(client, await deviceKey(user))
    const turn = () =>
      syncMailbox(
        nodeHost().host,
        app,
        phone.sealing,
        {
          accountId: account.id,
          incoming: { host: 'localhost', port: imap.port, secure: false },
          login: { user: 'testuser', password: 'testpass' },
        },
        { older: true }
      )
    const outcome = await turn()
    assert.isNull(outcome.problem)
    assert.lengthOf(await Message.all(), 2)
    await turn()
    assert.lengthOf(imap.contents('Archive'), 1)
    assert.lengthOf(imap.contents('INBOX'), 1)
    assert.lengthOf(await Message.all(), 2)
    assert.lengthOf(await db.from('mail_changes'), 0)
    const uids = await Message.query().whereNull('imapUid')
    assert.lengthOf(uids, 0)
  })

  test('a provider that signs the page out, and another device that’s just looking', async ({
    client,
    assert,
  }) => {
    const { there, sync, user, account } = await ada(client)
    there.deliver(rawMessage(1))
    const phone = chatterWith(client, await deviceKey(user))
    await phone.request('POST', `/api/mail/courier/${account.id}/begin`)
    const busy = await sync()
    assert.isTrue(busy.busy)
    await phone.request('POST', `/api/mail/courier/${account.id}/end`, { problem: null })
    there.token = 'another'
    const signedOut = await sync()
    assert.match(signedOut.problem!, /signed this device out/)
    assert.lengthOf(await Message.all(), 0)
  })

  /** A message that waits to go, and one attempt at it. */
  async function outgoing(client: ApiClient, provider: 'google' | 'microsoft') {
    const mine = await ada(client, provider)
    const { user, phone, account, service, chatter } = mine
    const sealer = new Sealer(phone.sealing)
    const { from, to, cc, bcc, subject, text, html, messageId } = draft
    const parts = await sealer.parts(
      { from, to, cc, bcc, subject, snippet: '' },
      { text },
      {
        html,
        replyTo: [],
        messageId,
        inReplyTo: null,
        references: null,
        listUnsubscribe: null,
        listUnsubscribePost: false,
      }
    )
    const ids = sealer.ids({ messageId, inReplyTo: null, references: null })
    const made = await call(client, user, null, 'post', '/api/mail/sealed-drafts', {
      ...parts,
      from: account.id,
    })
    made.assertStatus(201)
    const { id } = made.body().message
    await call(client, user, null, 'post', `/api/mail/sealed-drafts/${id}/schedule`, {
      ...parts,
      ...ids,
      delay: 0,
    })
    const { sealSalt } = await Message.findOrFail(id)
    const waiting = { id, salt: sealSalt! }
    const send = (text2 = text) =>
      sendThrough(service(), chatter, phone.sealing, waiting, { ...draft, text: text2 }, () => 'b')
    return { ...mine, id: id as number, send }
  }

  for (const provider of ['google', 'microsoft'] as const) {
    test(`${provider}: sends each message once, with Bcc only for the provider to read`, async ({
      client,
      assert,
    }) => {
      const { there, send, id } = await outgoing(client, provider)
      assert.deepEqual(await send(), { state: 'sent' })
      assert.deepEqual(await send(), { state: 'gone' })
      assert.lengthOf(there.sent, 1)
      assert.include(there.sent[0], 'Message-ID: <made-here@example.com>')
      assert.include(there.sent[0], 'Bcc: hidden@example.org')
      const message = await Message.findOrFail(id)
      assert.equal(message.folder, 'sent')
      assert.deepEqual(await leaked(), [])
    })
  }

  test('an answer that’s lost, or says something broke, is never sent again by itself', async ({
    client,
    assert,
  }) => {
    for (const trouble of ['taken, but lost', { status: 503, body: {} }] as const) {
      const { there, send, id } = await outgoing(client, 'google')
      there.sending = () => trouble
      assert.deepEqual(await send(), { state: 'unsure' })
      assert.deepEqual(await send(), { state: 'gone' })
      const message = await Message.findOrFail(id)
      assert.isNotNull(message.sendUnsureAt)
      assert.isAtMost(there.sent.length, 1)
      await db.from('users').delete()
    }
  })

  test('refused, too large, or signed out: nothing went', async ({ client, assert }) => {
    const { there, send, id } = await outgoing(client, 'microsoft')
    const large = await send('x'.repeat(3 * 1024 * 1024))
    assert.equal(large.state, 'waiting')
    assert.match((large as { problem: string }).problem, /too large/)
    there.token = 'another'
    const signedOut = await send()
    assert.equal(signedOut.state, 'waiting')
    there.token = 'good-token'
    there.sending = () => ({ status: 403, body: { error: { message: 'Looks like spam' } } })
    assert.deepEqual(await send(), { state: 'refused' })
    const back = await Message.findOrFail(id)
    assert.equal(back.folder, 'drafts')
    assert.match(back.sendError!, /Looks like spam/)
    assert.lengthOf(there.sent, 0)
  })

  test('a Message-ID that Gmail replaced is known when the copy comes in', async ({
    client,
    assert,
  }) => {
    const { there, send, id, phone } = await outgoing(client, 'google')
    there.renames = true
    await send()
    const own = new Sealer(phone.sealing).ids({
      messageId: '<own@mail>',
      inReplyTo: null,
      references: null,
    })
    const message = await Message.findOrFail(id)
    assert.equal(message.messageId, own.messageId)
  })

  test('the page’s key ends by itself', async ({ client, assert }) => {
    const { sync, user } = await ada(client)
    const query = db.from('mail_devices').where('user_id', user.id)
    const [device] = await query.clone()
    assert.isTrue(Boolean(device.website))
    const { expiresAt } = await MailDevice.findOrFail(device.id)
    assert.isBelow(expiresAt.diffNow('hours').hours, 2.1)
    await query.update({ expires_at: '2020-01-01 00:00:00' })
    await assert.rejects(() => sync(), /signed out/)
  })
})
