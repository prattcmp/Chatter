import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import Scheduler from '#services/mail/scheduler'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import Rule from '#models/mail/rule'
import { drainBackground } from '#services/mail/background'
import PhoneMail, { WAKE_EVERY_MS } from '#services/mail/phone_mail'
import PushRegistration from '#models/push_registration'
import PushService, { NEW_MAIL } from '#services/push_service'
import MailSeal from '#services/mail/mail_seal'
import MailSyncService from '#services/mail/mail_sync_service'
import { randomBytes } from 'node:crypto'
import { openBytes } from '#shared/e2ee/mail'
import { type SyncOptions, type SyncOutcome, syncMailbox } from '#shared/mail/device/sync'
import type { SealedFile } from '#shared/mail/sealed'
import { nodeHost } from '#tests/device_host'
import { freshMail, person } from '#tests/email_helpers'
import { call } from '#tests/e2ee_helpers'
import { overrideConfig } from '#tests/helpers'
import { rawMessage, startImapServer as startServer } from '#tests/imap'
import { phoneEngine } from '#tests/phone_engine'
import { toB64 } from '#shared/e2ee/bytes'
import { Phone, chatterWith, deviceKey, leaked, secretMail } from '#tests/mail_phone'

type Folders = Parameters<typeof startServer>[1]

const startImapServer = (messages: Parameters<typeof startServer>[0], folders: Folders = {}) =>
  startServer(messages, folders, { tls: true })

type ImapServer = Awaited<ReturnType<typeof startImapServer>>

const fetched = async (turn: Promise<SyncOutcome>) => {
  const outcome = await turn
  if (outcome.problem) throw new Error(outcome.problem)
  return outcome.fetched
}

const statusOf = async (reply: Promise<{ status: number }>) => {
  const { status } = await reply
  return status
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)

test.group('Mailboxes people’s devices fetch', (group) => {
  freshMail(group)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.teardown(() => MailSeal.forgetBatches())

  /** Ada's phone, with a mailbox on `imap` that only her devices sign in to. */
  async function ada(client: ApiClient, imap: ImapServer) {
    const user = await person('ada@example.com', 'Ada Lovelace')
    await MailAccount.query().where('userId', user.id).delete()
    const phone = await Phone.create(client, user)
    const on = await phone.turnOn(client)
    on.assertStatus(200)
    const added = await call(client, user, null, 'post', '/api/mail/accounts', {
      emailAddress: 'ada@example.com',
      fetchedBy: 'devices',
    })
    added.assertStatus(201)
    const [account] = await MailAccount.query().where('userId', user.id)
    const chatter = chatterWith(client, await deviceKey(user))
    const turn = (options: SyncOptions = {}, by = chatter) =>
      syncMailbox(
        nodeHost().host,
        by,
        phone.sealing,
        {
          accountId: account.id,
          incoming: { host: 'localhost', port: imap.port, secure: false },
          login: { user: 'testuser', password: 'testpass' },
        },
        options
      )
    const list = async (folder: string) => {
      const response = await call(client, user, null, 'get', `/api/mail/messages?folder=${folder}`)
      const messages = response.body().messages as any[]
      return Promise.all(
        messages.map(async (m) => ({
          id: m.id,
          isRead: m.isRead,
          subject: await phone.listedAs(m),
        }))
      )
    }
    return { user, phone, account, chatter, turn, list }
  }

  test('the phone brings mail in, and the server never sees it or the sign-in', async ({
    client,
    assert,
    cleanup,
  }) => {
    const imap = await startImapServer([{ raw: secretMail(), flags: ['\\Seen', '\\Flagged'] }], {
      Sent: { specialUse: '\\Sent', messages: [{ raw: rawMessage(2) }] },
      Receipts: { messages: [{ raw: rawMessage(3) }] },
    })
    cleanup(() => imap.close())
    const { user, phone, account, turn, list } = await ada(client, imap)

    const outcome = await turn({ older: true })
    assert.deepEqual(outcome, { fetched: 3, busy: false, more: false, problem: null })
    await drainBackground()
    assert.deepEqual(await leaked(), [])
    const everything = JSON.stringify(await db.from('mail_accounts').where('id', account.id))
    assert.notInclude(everything, 'testuser')
    assert.notInclude(everything, 'testpass')

    const [listed] = await list('inbox')
    assert.deepInclude(listed, { subject: 'Quarterly secret', isRead: true })
    const message = await phone.show(client, listed.id)
    const opened = await phone.open(message)
    assert.deepInclude(opened, {
      from: { name: 'Grace Hopper', address: 'grace@example.org' },
      messageId: '<secret-id-1@example.org>',
    })
    assert.include(opened.html, '<b>under the oak</b>')
    assert.include(opened.text, 'the treasure is under the oak')
    const [file] = message.sealed.files as SealedFile[]
    const download = await call(client, user, null, 'get', `/api/mail/attachments/${file.id}`)
    const bytes = await openBytes(
      phone.item(file.sealed),
      'file',
      new Uint8Array(download.body() as Buffer)
    )
    assert.equal(Buffer.from(bytes).toString().trim(), 'dig here')
    assert.lengthOf(await list('sent'), 1)

    // Another turn: nothing comes twice.
    const again = await turn({ older: true })
    assert.equal(again.fetched, 0)
    assert.lengthOf(await Message.all(), 3)
  })

  test('older mail comes in behind the newest, and new mail after', async ({
    client,
    assert,
    cleanup,
  }) => {
    const imap = await startImapServer(range(1, 45).map((n) => ({ raw: rawMessage(n) })))
    cleanup(() => imap.close())
    const { turn } = await ada(client, imap)

    // The first turn only starts it off; new mail then comes without the rest.
    assert.equal(await fetched(turn()), 0)
    imap.deliver(rawMessage(46))
    assert.equal(await fetched(turn()), 1)
    assert.lengthOf(await Message.all(), 1)

    // Out of time from the start: nothing's lost, and it says there's more.
    const late = await turn({ older: true, until: Date.now() - 1 })
    assert.deepInclude(late, { fetched: 0, more: true, problem: null })
    assert.equal(await fetched(turn({ older: true })), 45)
    const messages = await Message.query().orderBy('imapUid')
    assert.deepEqual(
      messages.map((message) => message.imapUid),
      range(1, 46)
    )
  })

  test('what’s done in Chatter is done on the mail server, and the other way round', async ({
    client,
    assert,
    cleanup,
  }) => {
    const imap = await startImapServer(
      range(1, 5).map((n) => ({ raw: rawMessage(n) })),
      {
        Archive: { specialUse: '\\Archive' },
        Trash: { specialUse: '\\Trash' },
      }
    )
    cleanup(() => imap.close())
    const { user, turn, list } = await ada(client, imap)
    await turn({ older: true })
    const inInbox = await list('inbox')
    const byN = new Map(inInbox.map((m) => [Number(m.subject.split(' ').pop()), m.id]))
    const change = async (n: number, body: object) => {
      const response = await call(
        client,
        user,
        null,
        'patch',
        `/api/mail/messages/${byN.get(n)}`,
        body
      )
      response.assertStatus(200)
      await drainBackground()
    }
    await change(1, { isRead: true, isStarred: true })
    await change(2, { folder: 'archive' })
    await change(2, { isRead: true })
    assert.deepEqual(imap.contents('Archive'), [])
    // Before the phone has made them, it doesn't take the server's word instead.
    imap.remove('INBOX', 'Outside message 3')

    await turn()
    const inbox = imap.contents('INBOX')
    assert.sameMembers(inbox.find((m: any) => m.subject.endsWith(' 1')).flags, [
      '\\Seen',
      '\\Flagged',
    ])
    assert.deepEqual(
      imap.contents('Archive').map((m: any) => [m.subject, m.flags.includes('\\Seen')]),
      [['Outside message 2', true]]
    )
    assert.lengthOf(await db.from('mail_changes'), 0)
    assert.isNull(await Message.find(byN.get(3)))
    const moved = await Message.findOrFail(byN.get(2))
    assert.deepInclude(moved.serialize(), { folder: 'archive', imapPath: 'Archive' })

    // Deleted for good, from Trash.
    await change(4, { folder: 'trash' })
    await turn()
    assert.lengthOf(imap.contents('Trash'), 1)
    await call(client, user, null, 'delete', `/api/mail/messages/${byN.get(4)}`)
    await drainBackground()
    await turn()
    assert.lengthOf(imap.contents('Trash'), 0)
    assert.lengthOf(await db.from('mail_changes'), 0)
    // Nothing came back as if it were new.
    assert.lengthOf(await Message.all(), 3)
  })

  test('rules run on the phone, and what they do is done here', async ({
    client,
    assert,
    cleanup,
  }) => {
    const imap = await startImapServer([], { Archive: { specialUse: '\\Archive' } })
    cleanup(() => imap.close())
    const { user, turn, list } = await ada(client, imap)
    const rule = (field: 'subject' | 'body', value: string, position: number) =>
      Rule.create({
        userId: user.id,
        name: value,
        enabled: true,
        match: 'all',
        conditions: [{ field, op: 'contains', value }],
        actions: [{ type: 'move', folder: 'archive' }, { type: 'mark_read' }],
        stopProcessing: false,
        position,
      })
    await rule('body', 'body 1', 1)
    await turn({ older: true })
    imap.deliver(rawMessage(1))
    imap.deliver(rawMessage(2))
    assert.equal(await fetched(turn()), 2)
    await drainBackground()
    const archived = await list('archive')
    assert.deepEqual(
      archived.map(({ subject, isRead }) => [subject, isRead]),
      [['Outside message 1', true]]
    )
    assert.lengthOf(await list('inbox'), 1)
    // And on the mail server, at the phone's next turn.
    await turn()
    assert.lengthOf(imap.contents('Archive'), 1)
    assert.lengthOf(imap.contents('INBOX'), 1)
  })

  test('a rule that asks AI waits for its owner’s computer, and the server learns only whether it matched', async ({
    client,
    assert,
    cleanup,
  }) => {
    const imap = await startImapServer([], { Archive: { specialUse: '\\Archive' } })
    cleanup(() => imap.close())
    const { user, turn, list } = await ada(client, imap)
    const ai = { field: 'ai', question: 'Is it a newsletter?', model: 'qwen3-0.6b' } as const
    const make = (rule: Partial<Rule>) =>
      Rule.create({
        userId: user.id,
        name: 'A rule',
        enabled: true,
        match: 'all',
        stopProcessing: false,
        position: 1,
        ...rule,
      })
    const asks = await make({ conditions: [ai], actions: [{ type: 'move', folder: 'archive' }] })
    const never = await make({
      conditions: [{ field: 'subject', op: 'contains', value: 'nothing has this' }, ai],
      actions: [{ type: 'move', folder: 'trash' }],
      position: 2,
    })
    const plain = await make({
      match: 'any',
      conditions: [{ field: 'subject', op: 'contains', value: 'message 1' }, ai],
      actions: [{ type: 'star' }],
      position: 3,
    })
    await turn({ older: true })
    imap.deliver(rawMessage(1))
    imap.deliver(rawMessage(2))
    assert.equal(await fetched(turn()), 2)
    await drainBackground()

    // What needs no AI is done. The rest shows in the Inbox until the computer has looked.
    const inbox = await list('inbox')
    const idOf = (n: number) => inbox.find((m) => m.subject === `Outside message ${n}`)!.id
    const [one, two] = [idOf(1), idOf(2)]
    const starred = await Message.findOrFail(one)
    assert.isTrue(starred.isStarred)
    const waiting = async (as = user) => {
      const reply = await call(client, as, null, 'get', '/api/mail/rules/waiting')
      return reply.body().waiting as { id: number; rules: number[] }[]
    }
    assert.sameDeepMembers(await waiting(), [
      { id: one, rules: [asks.id] },
      { id: two, rules: [asks.id, plain.id] },
    ])
    const opened = await call(client, user, null, 'get', `/api/mail/rules/inbox?ids=${two}`)
    const [sealed] = opened.body().messages
    assert.equal(sealed.id, two)
    assert.isString(sealed.sealed.text)

    const settle = async (id: number, checked: number[], matched: number[], as = user) => {
      const path = `/api/mail/rules/waiting/${id}`
      const reply = await call(client, as, null, 'post', path, { checked, matched })
      return reply.body().changed as boolean
    }
    // Nobody else's, and only the rules that wait for it.
    const eve = await person('eve@example.com', 'Eve')
    assert.isFalse(await settle(one, [asks.id], [asks.id], eve))
    assert.deepEqual(await waiting(eve), [])
    assert.isFalse(await settle(one, [never.id], [never.id]))
    assert.lengthOf(await list('inbox'), 2)

    assert.isTrue(await settle(one, [asks.id], [asks.id]))
    assert.isFalse(await settle(two, [asks.id], []))
    assert.deepEqual(await waiting(), [{ id: two, rules: [plain.id] }])
    assert.lengthOf(await list('archive'), 1)
    // Another computer says the same a moment later: it's done already.
    assert.isFalse(await settle(one, [asks.id], [asks.id]))
    await drainBackground()
    await turn()
    assert.lengthOf(imap.contents('Archive'), 1)

    // Not what its owner has moved since.
    await call(client, user, null, 'patch', `/api/mail/messages/${two}`, { folder: 'archive' })
    assert.deepEqual(await waiting(), [])
    await drainBackground()
    assert.deepEqual(await leaked(), [])
  })

  test('one device at a time, only its owner’s, and only while it’s encrypted', async ({
    client,
    assert,
    cleanup,
  }) => {
    const imap = await startImapServer([{ raw: rawMessage(1) }])
    cleanup(() => imap.close())
    const { user, account, chatter, turn } = await ada(client, imap)
    const base = `/api/mail/courier/${account.id}`

    const other = chatterWith(client, await deviceKey(user))
    assert.equal(await statusOf(other.request('POST', `${base}/begin`)), 200)
    const waiting = await turn({ older: true })
    assert.deepInclude(waiting, { busy: true, fetched: 0 })
    assert.equal(await statusOf(chatter.request('PUT', `${base}/folders`, { folders: [] })), 409)
    assert.equal(await statusOf(other.request('POST', `${base}/end`, { problem: null })), 200)
    assert.equal(await fetched(turn({ older: true })), 1)

    const grace = await person('grace@example.org', 'Grace Hopper')
    const theirs = chatterWith(client, await deviceKey(grace))
    assert.equal(await statusOf(theirs.request('POST', `${base}/begin`)), 404)
    const nobody = chatterWith(client, randomBytes(32).toString('base64url'))
    assert.equal(await statusOf(nobody.request('POST', `${base}/begin`)), 401)

    // Someone whose mail isn't encrypted can't have one: the server would see it.
    const refused = await call(client, grace, null, 'post', '/api/mail/accounts', {
      emailAddress: 'grace2@example.org',
      fetchedBy: 'devices',
    })
    refused.assertStatus(409)
  })

  test('mail sealed to other keys is turned down, and the server doesn’t fetch it itself', async ({
    client,
    assert,
    cleanup,
  }) => {
    const imap = await startImapServer([{ raw: rawMessage(1) }])
    cleanup(() => imap.close())
    const { phone, account, chatter } = await ada(client, imap)
    const mailbox = {
      accountId: account.id,
      incoming: { host: 'localhost', port: imap.port, secure: false },
      login: { user: 'testuser', password: 'testpass' },
    }
    const wrong = phone.reset().sealing
    await assert.rejects(
      () => syncMailbox(nodeHost().host, chatter, wrong, mailbox, { older: true }),
      'Your encryption keys changed.'
    )
    assert.lengthOf(await Message.all(), 0)

    const bad = { ...mailbox, login: { user: 'testuser', password: 'nope' } }
    const outcome = await syncMailbox(nodeHost().host, chatter, phone.sealing, bad)
    assert.isNotNull(outcome.problem)
    await account.refresh()
    assert.equal(account.lastSyncError, outcome.problem)
    assert.isFalse(account.canFetch)
    assert.isFalse(MailSyncService.backfilling(account.id))
  })

  test('phones are woken every so often to look for mail themselves', async ({
    client,
    assert,
    cleanup,
  }) => {
    const imap = await startImapServer([{ raw: rawMessage(1) }])
    cleanup(() => imap.close())
    const push = PushService.fake()
    cleanup(push.restore)
    PhoneMail.reset()
    const { user, turn } = await ada(client, imap)
    await PushRegistration.create({ userId: user.id, apnsToken: 'cd'.repeat(32) })
    const later = (times: number) => Date.now() + times * WAKE_EVERY_MS + 1000

    await PhoneMail.wakeFetchers()
    await PhoneMail.wakeFetchers()
    assert.lengthOf(push.sent, 1)
    assert.deepEqual(push.sent[0].payload, NEW_MAIL)
    // Just fetched, by this phone or another device: nothing to look for yet.
    await turn()
    PhoneMail.reset()
    await PhoneMail.wakeFetchers()
    assert.lengthOf(push.sent, 1)
    await PhoneMail.wakeFetchers(later(1))
    assert.lengthOf(push.sent, 2)
    PhoneMail.reset()
  })

  test('the iPhone’s engine does the same, on nothing but what Swift gives it', async ({
    client,
    assert,
    cleanup,
  }) => {
    const latin = secretMail()
      .replace('the treasure is', 'der Schatz f\xfcr dich, the treasure is')
      .replace('charset=utf-8', 'charset=iso-8859-1')
    const imap = await startImapServer([{ raw: latin }], { Sent: { specialUse: '\\Sent' } })
    cleanup(() => imap.close())
    const { phone, account, chatter, list } = await ada(client, imap)
    const engine = await phoneEngine(chatter)
    const access = {
      incoming: { host: 'localhost', port: imap.port, secure: false },
      outgoing: { host: 'localhost', port: 1, secure: true },
      login: { user: 'testuser', password: 'testpass' },
    }
    const outcome = await engine.run({
      kind: 'sync',
      accountId: account.id,
      access,
      publicKey: phone.sealing.publicKey,
      hashKey: toB64(phone.sealing.hashKey),
      older: true,
    })
    assert.deepEqual(outcome, { fetched: 1, busy: false, more: false, problem: null })
    assert.deepEqual(await leaked(), [])
    const [listed] = await list('inbox')
    const opened = await phone.open(await phone.show(client, listed.id))
    assert.include(opened.html, 'der Schatz für dich')
    assert.equal(opened.files[0].filename, 'map-of-the-garden.txt')
  })

  test('a mailbox the server fetched becomes Private: its sign-in goes, its mail stays', async ({
    client,
    assert,
    cleanup,
  }) => {
    const imap = await startImapServer(
      range(1, 3).map((n) => ({ raw: rawMessage(n) })),
      { Archive: { specialUse: '\\Archive' } }
    )
    cleanup(() => imap.close())
    const { user, account, turn, list } = await ada(client, imap)
    await MailAccount.query().where('id', account.id).delete()
    const plain = await startServer(range(1, 3).map((n) => ({ raw: rawMessage(n) })))
    cleanup(() => plain.close())
    const mine = await MailAccount.create({
      id: account.id,
      userId: user.id,
      emailAddress: 'ada@example.com',
      isDefault: true,
      imapHost: '127.0.0.1',
      imapPort: plain.port,
      imapSecure: false,
      imapUsername: 'testuser',
      imapPassword: 'testpass',
      smtpHost: '127.0.0.1',
      smtpPassword: 'other-pass',
    })
    await MailSyncService.sync(await MailAccount.findOrFail(mine.id))
    await drainBackground()
    assert.lengthOf(await Message.all(), 3)
    const path = `/api/mail/accounts/${mine.id}`
    const change = { emailAddress: 'ada@example.com', fetchedBy: 'devices' }

    // Not while something waits to go out from it: only the server could send that.
    const waiting = await Message.firstOrFail()
    await waiting.merge({ folder: 'scheduled' }).save()
    const refused = await call(client, user, null, 'put', path, change)
    refused.assertStatus(409)
    await waiting.merge({ folder: 'inbox' }).save()

    const switched = await call(client, user, null, 'put', path, change)
    switched.assertStatus(200)
    assert.equal(switched.body().account.fetchedBy, 'devices')
    const [row] = await db.from('mail_accounts').where('id', mine.id)
    for (const column of ['imap_password', 'smtp_password', 'imap_host', 'imap_username']) {
      assert.isNull(row[column], column)
    }
    assert.notInclude(JSON.stringify(row), 'testuser')
    // A device goes on from where the server was: the same mail, once, and what's new.
    imap.deliver(rawMessage(4))
    assert.equal(await fetched(turn({ older: true })), 1)
    assert.lengthOf(await list('inbox'), 4)

    // And back. What no device had done yet, the server does.
    const [newest] = await list('inbox')
    await call(client, user, null, 'patch', `/api/mail/messages/${newest.id}`, { isRead: true })
    await drainBackground()
    assert.lengthOf(await db.from('mail_changes'), 1)
    const back = await call(client, user, null, 'put', path, {
      emailAddress: 'ada@example.com',
      fetchedBy: 'server',
      imapHost: '127.0.0.1',
      imapPort: plain.port,
      imapSecure: false,
      imapPassword: 'testpass',
    })
    back.assertStatus(200)
    assert.equal(back.body().account.fetchedBy, 'server')
    assert.isTrue(back.body().account.canFetch)
    assert.lengthOf(await db.from('mail_changes'), 0)
    await drainBackground()
    assert.isNotEmpty(await db.from('mail_account_folders').where('mail_account_id', mine.id))
  })

  test('Always on for a vacation reply, and Private again after', async ({
    assert,
    client,
    cleanup,
  }) => {
    const imap = await startImapServer([])
    const plain = await startServer([], {})
    cleanup(() => void Promise.all([imap.close(), plain.close()]))
    const { user, account } = await ada(client, imap)
    const path = `/api/mail/accounts/${account.id}`
    const ends = DateTime.now().plus({ days: 7 })
    const lend = () =>
      call(client, user, null, 'put', path, {
        emailAddress: 'ada@example.com',
        fetchedBy: 'server',
        imapHost: '127.0.0.1',
        imapPort: plain.port,
        imapSecure: false,
        imapPassword: 'testpass',
        smtpHost: '127.0.0.1',
        smtpPassword: 'testpass',
        privateAgainAt: ends.toISO(),
      })
    const vacation = (change: object) =>
      call(client, user, null, 'put', '/api/mail/vacation', {
        enabled: true,
        endsAt: ends.toISO(),
        body: 'Away',
        ...change,
      })
    const signIn = async () => {
      const [row] = await db.from('mail_accounts').where('id', account.id)
      return { by: row.fetched_by, imap: row.imap_password, smtp: row.smtp_password }
    }
    const gone = { by: 'devices', imap: null, smtp: null }

    const on = await vacation({})
    on.assertStatus(200)
    const lent = await lend()
    lent.assertStatus(200)
    assert.equal(lent.body().account.fetchedBy, 'server')
    assert.isNotNull(lent.body().account.privateAgainAt)
    await drainBackground()
    await Scheduler.runDue(ends.minus({ minutes: 1 }))
    const during = await signIn()
    assert.equal(during.by, 'server')
    assert.isNotNull(during.imap)

    // Not in the middle of something still to go out.
    const waiting = await Message.create({
      userId: user.id,
      mailAccountId: account.id,
      folder: 'scheduled',
      source: 'composed',
      sendAt: ends.plus({ years: 1 }),
      date: DateTime.now(),
      isRead: true,
      isStarred: false,
      to: [],
      cc: [],
      bcc: [],
      replyTo: [],
      subject: '',
      textBody: '',
      snippet: '',
    })
    await Scheduler.runDue(ends.plus({ minutes: 1 }))
    const held = await signIn()
    assert.equal(held.by, 'server')
    await waiting.delete()
    await Scheduler.runDue(ends.plus({ minutes: 1 }))
    assert.deepEqual(await signIn(), gone)

    // Turned off early: right away.
    await lend()
    await drainBackground()
    const off = await vacation({ enabled: false })
    off.assertStatus(200)
    await Scheduler.runDue(DateTime.now().plus({ seconds: 1 }))
    assert.deepEqual(await signIn(), gone)

    // Always on by choice: it stays, whatever the vacation reply does.
    await call(client, user, null, 'put', path, {
      emailAddress: 'ada@example.com',
      fetchedBy: 'server',
      imapHost: '127.0.0.1',
      imapPort: plain.port,
      imapSecure: false,
      imapPassword: 'testpass',
    })
    await drainBackground()
    await vacation({ enabled: false })
    await Scheduler.runDue(ends.plus({ years: 1 }))
    const stays = await signIn()
    assert.equal(stays.by, 'server')
  })
})
