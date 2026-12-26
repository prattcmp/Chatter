import { test } from '@japa/runner'
import type { ApiClient, ApiResponse } from '@japa/api-client'
import { DateTime } from 'luxon'
import MailAccount from '#models/mail/mail_account'
import MailDevice from '#models/mail/mail_device'
import Message from '#models/mail/message'
import PushRegistration from '#models/push_registration'
import User from '#models/user'
import { NATIVE_ORIGIN } from '#services/client_request'
import { sqlTime } from '#services/database'
import { drainBackground } from '#services/mail/background'
import { storeRawMessage } from '#services/mail/mail_store'
import MailSyncService from '#services/mail/mail_sync_service'
import PhoneMail, { WAKE_EVERY_MS } from '#services/mail/phone_mail'
import PushService, { NEW_MAIL } from '#services/push_service'
import { freshMail, localUser } from '#tests/email_helpers'
import {
  changePasswordRequest,
  givePassword,
  overrideConfig,
  recentlyConfirmed,
  resetDatabase,
} from '#tests/helpers'
import { rawMessage, startImapServer } from '#tests/imap'

const PHONE = 'cd'.repeat(32)

/** The iPhone app: its session in a jar, like the page, and its mail key, like MailInBackground.swift. */
function iphone(client: ApiClient) {
  let jar = '{}'
  const send = async (method: 'get' | 'post', path: string, body?: object) => {
    const session = JSON.parse(jar)
    const request = client[method](path)
      .header('origin', NATIVE_ORIGIN)
      .header('user-agent', 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 ChatterApp/1')
      .header('x-chatter-session', jar)
      .header('x-xsrf-token', decodeURIComponent(session['XSRF-TOKEN'] ?? ''))
      .accept('json')
    const response: ApiResponse = await (body ? request.json(body) : request)
    jar = response.header('x-chatter-session') ?? jar
    return response
  }
  return {
    send,
    async open(renew = false) {
      await send('get', '/app-state')
      const response = await send('post', '/api/mail/device', { renew })
      response.assertStatus(200)
      return response.body() as { allowed: boolean; key: string | null }
    },
    /** In the background: only the key, nothing of the session. */
    fetch: (key: string, etag?: string) => {
      const request = client.get('/api/mail/ready').header('authorization', `Bearer ${key}`)
      return etag ? request.header('if-none-match', etag) : request
    },
  }
}

type Phone = ReturnType<typeof iphone>

/** What the phone would have, with this key. */
async function readyOn(phone: Phone, key: string | null) {
  const response = await phone.fetch(key!)
  response.assertStatus(200)
  return response.body()
}

async function refused(phone: Phone, key: string | null) {
  const response = await phone.fetch(key!)
  response.assertStatus(401)
}

const arrive = (user: User, raw: string) =>
  storeRawMessage(user.id, Buffer.from(raw), { folder: 'inbox', source: 'imap' })

const imapAccount = (user: User, port: number, fields: Partial<MailAccount> = {}) =>
  MailAccount.create({
    userId: user.id,
    emailAddress: 'ada@example.com',
    isDefault: true,
    imapHost: '127.0.0.1',
    imapPort: port,
    imapSecure: false,
    imapUsername: 'testuser',
    imapPassword: 'testpass',
    ...fields,
  })

test.group('Mail ready on the iPhone: what it fetches', (group) => {
  freshMail(group)

  test('the key reads the Inbox whole, and reading it changes nothing', async ({
    client,
    assert,
  }) => {
    const user = await localUser()
    await arrive(user, rawMessage(1))
    await arrive(user, rawMessage(2))
    const phone = iphone(client)
    const { allowed, key } = await phone.open()
    assert.isTrue(allowed)
    assert.match(key!, /^[\w-]{43}$/)
    const device = await MailDevice.firstOrFail()
    assert.notInclude(JSON.stringify(device.$attributes), key!, 'only its hash is kept')

    const response = await phone.fetch(key!)
    response.assertStatus(200)
    assert.include(response.header('cache-control')!, 'no-store')
    const ready = response.body()
    assert.equal(ready.account, user.id)
    assert.equal(ready.state.mail.accounts[0].emailAddress, 'ada@example.com')
    assert.deepEqual(ready.folders.inbox, { total: 2, unread: 2 })
    assert.lengthOf(ready.inbox.messages, 2)
    assert.lengthOf(ready.messages, 2)

    // The same as the app gets when it asks for each itself.
    const list = await phone.send('get', '/api/mail/messages?folder=inbox')
    assert.deepEqual(ready.inbox, list.body())
    const [first] = ready.messages
    assert.isFalse(first.isRead)
    const stored = await Message.findOrFail(first.id)
    assert.isFalse(stored.isRead)
    const opened = await phone.send('get', `/api/mail/messages/${first.id}`)
    assert.deepEqual({ ...first, isRead: true }, opened.body().message)
  })

  test('nothing is sent when nothing changed', async ({ client, assert }) => {
    const user = await localUser()
    await arrive(user, rawMessage(1))
    const phone = iphone(client)
    const { key } = await phone.open()
    const before = await phone.fetch(key!)
    const etag = before.header('etag')!
    const same = await phone.fetch(key!, etag)
    same.assertStatus(304)
    assert.isEmpty(same.text() ?? '')
    await arrive(user, rawMessage(2))
    const changed = await phone.fetch(key!, etag)
    changed.assertStatus(200)
    assert.notEqual(changed.header('etag'), etag)
  })

  test('pictures inside a message come with it; big files and pictures from elsewhere stay behind', async ({
    client,
    assert,
  }) => {
    const user = await localUser()
    const mime = (subject: string, picture: Buffer) =>
      [
        'From: Grace <grace@example.org>',
        'To: ada@example.com',
        `Subject: ${subject}`,
        `Message-ID: <${subject}@example.org>`,
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary=b',
        '',
        '--b',
        'Content-Type: text/html',
        '',
        '<p>Look</p><img src="cid:pic"><img src="http://127.0.0.1:9/pixel.png">',
        '--b',
        'Content-Type: image/png',
        'Content-ID: <pic>',
        'Content-Transfer-Encoding: base64',
        '',
        picture.toString('base64'),
        '--b',
        'Content-Type: application/pdf; name=plan.pdf',
        'Content-Disposition: attachment; filename=plan.pdf',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.alloc(900_000, 7).toString('base64'),
        '--b--',
      ].join('\r\n')
    await arrive(user, mime('small', Buffer.from('a picture')))
    await arrive(user, mime('large', Buffer.alloc(300_000, 1)))
    const phone = iphone(client)
    const { key } = await phone.open()
    const ready = await readyOn(phone, key)

    // The big one is listed, and opened from the server.
    assert.sameMembers(
      ready.inbox.messages.map((m: { subject: string }) => m.subject),
      ['small', 'large']
    )
    assert.lengthOf(ready.messages, 1)
    const [message] = ready.messages
    assert.equal(message.subject, 'small')
    assert.include(message.html, Buffer.from('a picture').toString('base64'))
    assert.equal(message.blockedImages, 1)
    assert.isFalse(message.imagesShown)
    assert.deepEqual(
      message.attachments.map((file: { filename: string }) => file.filename),
      ['plan.pdf']
    )
  })

  test('only good keys work, and opening the app keeps one going', async ({ client, assert }) => {
    const user = await localUser()
    await arrive(user, rawMessage(1))
    const phone = iphone(client)
    const { key } = await phone.open()
    for (const bad of ['', 'x'.repeat(43), `${key}x`]) await refused(phone, bad)
    const keyless = await client.get('/api/mail/ready')
    keyless.assertStatus(401)
    // Opening the app again keeps the same key going.
    await MailDevice.query().update({ expiresAt: sqlTime(DateTime.now().plus({ days: 1 })) })
    const reopened = await phone.open(true)
    assert.isNull(reopened.key)
    const renewed = await MailDevice.firstOrFail()
    assert.isAbove(renewed.expiresAt.diffNow('days').days, 80)
    // A phone that lost its key gets a new one, and the old one stops.
    const second = await phone.open()
    await refused(phone, key)
    await readyOn(phone, second.key)
    assert.lengthOf(await MailDevice.all(), 1)
  })

  test('an old key stops working', async ({ client }) => {
    await localUser()
    const phone = iphone(client)
    const { key } = await phone.open()
    const device = await MailDevice.firstOrFail()
    await device.merge({ expiresAt: DateTime.now().minus({ minutes: 1 }) }).save()
    await refused(phone, key)
  })
})

test.group('Mail ready on the iPhone: signing out', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  const phoneOf = async (client: ApiClient, user: User, remembered = true, cookie?: string) => {
    const request = client
      .post('/api/mail/device')
      .loginAs(user)
      .withSession({ 'auth.remembered': remembered })
      .json({ renew: true })
      .accept('json')
      .withCsrfToken()
    const response = await (cookie ? request.withEncryptedCookie('mail_device', cookie) : request)
    response.assertStatus(200)
    return { ...response.body(), cookie: response.cookie('mail_device')?.value }
  }
  const status = async (client: ApiClient, key: string, path = '/api/mail/ready') => {
    const request = client.get(path).header('authorization', `Bearer ${key}`).accept('json')
    const response = await request
    return response.status()
  }

  test('the key opens nothing else', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { key } = await phoneOf(client, ada)
    assert.equal(await status(client, key), 200)
    for (const path of ['/api/mail/folders', '/api/mail/messages?folder=sent']) {
      assert.equal(await status(client, key, path), 401)
    }
  })

  test('a phone stops when it signs out, and when someone else signs in on it', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const bob = await User.create({ email: 'bob@example.com', fullName: 'Bob' })
    const adas = await phoneOf(client, ada)
    const bobs = await phoneOf(client, bob, true, adas.cookie)
    assert.equal(await status(client, adas.key), 401)
    assert.equal(await status(client, bobs.key), 200)
    await client
      .post('/logout')
      .loginAs(bob)
      .withEncryptedCookie('mail_device', bobs.cookie)
      .withCsrfToken()
      .redirects(0)
    assert.equal(await status(client, bobs.key), 401)
  })

  test('without "Keep me signed in" a phone gets no key', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const kept = await phoneOf(client, ada)
    const phone = await phoneOf(client, ada, false, kept.cookie)
    assert.deepInclude(phone, { allowed: false, key: null })
    assert.equal(await status(client, kept.key), 401)
  })

  test('changing the password stops every other phone', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await givePassword(ada, 'old-password')
    const other = await phoneOf(client, ada)
    const own = await phoneOf(client, ada)
    const { session, body } = await changePasswordRequest(ada.email!, 'old-password', 'new')
    await client
      .post('/settings/security/password')
      .loginAs(ada)
      .withSession(recentlyConfirmed({ 'auth.session_version': 0, ...session }))
      .withEncryptedCookie('mail_device', own.cookie)
      .json(body)
      .withCsrfToken()
      .redirects(0)
    assert.equal(await status(client, other.key), 401)
    assert.equal(await status(client, own.key), 200)
  })
})

test.group('Mail ready on the iPhone: the server looks for mail and wakes it', (group) => {
  freshMail(group)
  group.each.setup(() => PhoneMail.reset())

  test('mail that comes while the app is closed wakes the phone, saying nothing about it', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    const imap = await startImapServer([{ raw: rawMessage(1) }])
    cleanup(() => imap.close())
    const push = PushService.fake()
    cleanup(push.restore)
    const account = await imapAccount(user, imap.port)
    await PushRegistration.create({ userId: user.id, apnsToken: PHONE })

    // No phone fetches mail yet: this server doesn't look by itself.
    assert.equal(await PhoneMail.checkDue(), 0)
    const phone = iphone(client)
    const { key } = await phone.open()

    assert.equal(await PhoneMail.checkDue(), 1)
    await drainBackground()
    assert.deepEqual(push.sent, [{ token: PHONE, payload: NEW_MAIL }])
    assert.deepEqual(NEW_MAIL, { aps: { 'content-available': 1 }, mail: 1 })
    const ready = await readyOn(phone, key)
    assert.lengthOf(ready.inbox.messages, 1)

    // Just checked: not again until it's due.
    assert.equal(await PhoneMail.checkDue(), 0)
    const later = DateTime.now().plus({ minutes: 6 })
    assert.equal(await PhoneMail.checkDue(later), 1)
    await drainBackground()
    assert.lengthOf(push.sent, 1, 'nothing new, nobody woken')

    // More mail soon after: it waits its turn, then wakes the phone once.
    imap.deliver(rawMessage(2))
    await PhoneMail.checkDue(later)
    await drainBackground()
    imap.deliver(rawMessage(3))
    await PhoneMail.checkDue(later)
    await drainBackground()
    assert.lengthOf(push.sent, 1)
    await PhoneMail.wakeWaiting()
    assert.lengthOf(push.sent, 1)
    await PhoneMail.wakeWaiting(Date.now() + WAKE_EVERY_MS)
    assert.lengthOf(push.sent, 2)
    const all = await readyOn(phone, key)
    assert.lengthOf(all.inbox.messages, 3)

    // The server refused us: left alone for an hour.
    await account.refresh()
    await account.merge({ lastSyncError: 'Wrong password' }).save()
    assert.equal(await PhoneMail.checkDue(DateTime.now().plus({ minutes: 30 })), 0)
    assert.equal(await PhoneMail.checkDue(DateTime.now().plus({ minutes: 61 })), 1)
  })

  test('mail outside the Inbox wakes nobody', async ({ client, assert, cleanup }) => {
    const user = await localUser({ account: false })
    const imap = await startImapServer([], {
      Sent: { messages: [{ raw: rawMessage(1) }] },
      Spam: { messages: [{ raw: rawMessage(2) }] },
    })
    cleanup(() => imap.close())
    const push = PushService.fake()
    cleanup(push.restore)
    await imapAccount(user, imap.port)
    await PushRegistration.create({ userId: user.id, apnsToken: PHONE })
    await iphone(client).open()
    await PhoneMail.checkDue()
    await drainBackground()
    assert.lengthOf(await Message.all(), 2)
    assert.lengthOf(push.sent, 0)
  })

  test('a mailbox left out of the unified Inbox wakes nobody, and isn’t fetched', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    const imap = await startImapServer([{ raw: rawMessage(1) }])
    cleanup(() => imap.close())
    const push = PushService.fake()
    cleanup(push.restore)
    const account = await imapAccount(user, imap.port, { inUnifiedInbox: false })
    await PushRegistration.create({ userId: user.id, apnsToken: PHONE })
    const phone = iphone(client)
    const { key } = await phone.open()

    // It's still checked, so it's up to date when it's opened.
    assert.equal(await PhoneMail.checkDue(), 1)
    await drainBackground()
    assert.lengthOf(await Message.all(), 1)
    assert.lengthOf(push.sent, 0)
    const ready = await readyOn(phone, key)
    assert.lengthOf(ready.inbox.messages, 0)
    assert.lengthOf(ready.messages, 0)
    assert.deepEqual(ready.folders.inbox, { total: 0, unread: 0 })
    assert.deepEqual(ready.mailboxes, { [account.id]: { total: 1, unread: 1 } })
  })

  test('two syncs at once bring each message in once', async ({ assert, cleanup }) => {
    const user = await localUser({ account: false })
    const imap = await startImapServer([{ raw: rawMessage(1) }, { raw: rawMessage(2) }])
    cleanup(() => imap.close())
    const account = await imapAccount(user, imap.port)
    const again = await MailAccount.findOrFail(account.id)
    const results = await Promise.all([MailSyncService.sync(account), MailSyncService.sync(again)])
    assert.deepEqual(results[0], { fetched: 2, error: null })
    assert.deepEqual(results[1], results[0])
    assert.lengthOf(await Message.all(), 2)
  })

  test('a message opened in Chatter stays read after the next sync', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    const imap = await startImapServer([{ raw: rawMessage(1) }])
    cleanup(() => imap.close())
    const account = await imapAccount(user, imap.port)
    await MailSyncService.sync(account)
    const message = await Message.firstOrFail()
    await client.get(`/api/mail/messages/${message.id}`)
    await drainBackground()
    await MailSyncService.sync(account)
    await message.refresh()
    assert.isTrue(message.isRead)
  })
})
