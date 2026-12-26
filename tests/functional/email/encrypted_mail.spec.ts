import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import Attachment from '#models/mail/attachment'
import Contact from '#models/mail/contact'
import MailAccount from '#models/mail/mail_account'
import MailSettings from '#models/mail/mail_settings'
import Message from '#models/mail/message'
import ProtonAccount from '#models/mail/proton_account'
import Rule from '#models/mail/rule'
import type User from '#models/user'
import { drainBackground } from '#services/mail/background'
import MailSeal from '#services/mail/mail_seal'
import MailSealing from '#services/mail/mail_sealing'
import { storeRawMessage } from '#services/mail/mail_store'
import { readyMail } from '#services/mail/ready_mail'
import Scheduler from '#services/mail/scheduler'
import { emptyState } from '#proton/account'
import { type Bytes, randomBytes, toB64 } from '#shared/e2ee/bytes'
import {
  type ItemKeys,
  type MailKeys,
  type Seal,
  type SealedBody,
  type SealedHead,
  type SealedMeta,
  type SealedText,
  deriveMailKeys,
  itemKey,
  openBatchKey,
  openBytes,
  openJson,
  signMailKey,
} from '#shared/e2ee/mail'
import type { SealedFile, SealedMessage } from '#shared/mail/sealed'
import { accountOf, freshMail, person, posted, sendThrough } from '#tests/email_helpers'
import { TestDevice, call } from '#tests/e2ee_helpers'
import { overrideConfig } from '#tests/helpers'
import { startImapServer } from '#tests/imap'

/** Words that are in the test mail, and must be nowhere in the database once it's sealed. */
const SECRETS = [
  'Quarterly secret',
  'the treasure is under the oak',
  'grace@example.org',
  'Grace Hopper',
  'map-of-the-garden.txt',
  'dig here',
  'secret-id-1@example.org',
  'leave@list.example',
]

const secretMail = (extra: string[] = []) =>
  [
    'From: Grace Hopper <grace@example.org>',
    'To: Ada <ada@example.com>',
    'Subject: Quarterly secret',
    'Message-ID: <secret-id-1@example.org>',
    `Date: ${new Date().toUTCString()}`,
    'List-Unsubscribe: <mailto:leave@list.example>',
    ...extra,
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="b"',
    '',
    '--b',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>the treasure is <b>under the oak</b></p>',
    '--b',
    'Content-Type: text/plain; name="map-of-the-garden.txt"',
    'Content-Disposition: attachment; filename="map-of-the-garden.txt"',
    '',
    'dig here',
    '--b--',
  ].join('\r\n')

/** Everything the database holds, as text (blobs too). */
async function databaseText() {
  const tables: { name: string }[] = await db
    .from('sqlite_master')
    .where('type', 'table')
    .whereNot('name', 'like', 'sqlite_%')
    .select('name')
  let text = ''
  for (const { name } of tables) {
    for (const row of await db.from(name)) {
      for (const value of Object.values(row)) {
        text += `${Buffer.isBuffer(value) ? value.toString('latin1') : String(value)}\n`
      }
    }
  }
  return text
}

const leaked = async () => {
  const text = await databaseText()
  return SECRETS.filter((secret) => text.includes(secret))
}

/** One of someone's devices: it has their keys, and opens what the server hands it. */
class Phone {
  private constructor(
    readonly user: User,
    readonly keys: MailKeys,
    private readonly device: TestDevice
  ) {}

  static async create(client: ApiClient, user: User) {
    return new Phone(user, deriveMailKeys(randomBytes(32)), await TestDevice.create(client, user))
  }

  /** The same person after resetting their encryption: new keys, the same account. */
  reset() {
    return new Phone(this.user, deriveMailKeys(randomBytes(32)), this.device)
  }

  turnOn(client: ApiClient, options: object = {}) {
    return call(client, this.user, null, 'put', '/api/mail/encryption', {
      publicKey: this.keys.public,
      signature: signMailKey(
        this.device.local.identity.secrets,
        String(this.user.id),
        this.keys.public
      ),
      ...options,
    })
  }

  item(seal: Seal) {
    return itemKey(openBatchKey(this.keys, seal.key), seal.salt)
  }

  async head(message: { sealed: Seal & { head: string } }) {
    return openJson<SealedHead>(this.item(message.sealed), 'head', message.sealed.head)
  }

  async open(message: { sealed: SealedMessage }) {
    const { sealed } = message
    const item = this.item(sealed)
    return {
      ...(await openJson<SealedHead>(item, 'head', sealed.head)),
      ...(await openJson<SealedText>(item, 'text', sealed.text)),
      ...(await openJson<SealedBody>(item, 'body', sealed.body)),
      files: await Promise.all(sealed.files.map((file) => this.file(file))),
    }
  }

  /** What a list would show for it. */
  async listedAs(message: { sealed: Seal & { head: string } }) {
    const { subject } = await this.head(message)
    return subject
  }

  async subjectOf(message: { sealed: SealedMessage }) {
    const { subject } = await this.open(message)
    return subject
  }

  async fileNameIn(message: { sealed: SealedMessage }) {
    const { files } = await this.open(message)
    return files[0].filename
  }

  file(file: SealedFile) {
    return openJson<SealedMeta>(this.item(file.sealed), 'meta', file.sealed.meta)
  }

  /** What goes along when the server has to read this message. */
  release(message: { sealed: SealedMessage }): ItemKeys {
    return {
      message: toB64(this.item(message.sealed)),
      files: Object.fromEntries(
        message.sealed.files.map((file) => [file.id, toB64(this.item(file.sealed))])
      ),
    }
  }

  async show(client: ApiClient, id: number) {
    const response = await call(client, this.user, null, 'get', `/api/mail/messages/${id}`)
    response.assertStatus(200)
    return response.body().message
  }
}

/** What a stored message says about itself in the open. */
async function stillHas<K extends keyof Message>(id: number, what: K) {
  const message = await Message.findOrFail(id)
  return message[what]
}

const arrive = (user: User, raw = secretMail(), folder: 'inbox' | 'sent' = 'inbox') =>
  storeRawMessage(user.id, Buffer.from(raw), { folder, source: 'imap' })

test.group('Mail kept encrypted', (group) => {
  freshMail(group)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.teardown(() => MailSeal.forgetBatches())

  /** Ada, with a mail account and a device whose keys mail is sealed to. */
  async function ada(client: ApiClient) {
    const user = await person('ada@example.com', 'Ada Lovelace')
    const phone = await Phone.create(client, user)
    const response = await phone.turnOn(client)
    response.assertStatus(200)
    await drainBackground()
    return { user, phone }
  }

  test('new mail is nowhere in the database, and opens on its owner’s device', async ({
    client,
    assert,
  }) => {
    const { user, phone } = await ada(client)
    const stored = await arrive(user)
    await drainBackground()
    assert.deepEqual(await leaked(), [])
    // Whoever stored it could still read it: the rules are run on it.
    assert.equal(stored!.subject, 'Quarterly secret')

    const list = await call(client, user, null, 'get', '/api/mail/messages?folder=inbox')
    const [listed] = list.body().messages
    assert.equal(listed.subject, 'Encrypted: update Chatter to read this')
    assert.isNull(listed.from)
    assert.isTrue(listed.hasAttachments)
    assert.equal(await phone.listedAs(listed), 'Quarterly secret')

    const message = await phone.show(client, listed.id)
    assert.notInclude(JSON.stringify(message), 'treasure')
    const opened = await phone.open(message)
    assert.deepInclude(opened, {
      from: { name: 'Grace Hopper', address: 'grace@example.org' },
      messageId: '<secret-id-1@example.org>',
      listUnsubscribe: '<mailto:leave@list.example>',
    })
    assert.include(opened.text, 'the treasure is under the oak')
    assert.include(opened.html, '<b>under the oak</b>')
    assert.equal(opened.files[0].filename, 'map-of-the-garden.txt')

    const [file] = message.sealed.files as SealedFile[]
    const download = await call(client, user, null, 'get', `/api/mail/attachments/${file.id}`)
    const bytes = await openBytes(
      phone.item(file.sealed),
      'file',
      new Uint8Array(download.body() as Buffer)
    )
    assert.equal(Buffer.from(bytes).toString().trim(), 'dig here')
  })

  test('what was stored before is sealed too, with everything it left elsewhere', async ({
    client,
    assert,
  }) => {
    const user = await person('ada@example.com', 'Ada Lovelace')
    const stored = await arrive(user)
    await arrive(
      user,
      secretMail()
        .replace('To: Ada <ada@example.com>', 'To: Grace Hopper <grace@example.org>')
        .replace('secret-id-1', 'secret-id-2'),
      'sent'
    )
    await drainBackground()
    await db.table('mail_vacation_replies').insert({
      user_id: user.id,
      address: 'grace@example.org',
      sent_at: DateTime.now().toSQL({ includeOffset: false }),
    })
    const state = emptyState('p', 'ada@proton.example')
    state.messages.m1 = {
      ...({ id: 'm1', addressId: 'a', labelIds: ['0'], flags: 1, unread: true } as any),
      subject: 'Quarterly secret',
      from: '"Grace Hopper" <grace@example.org>',
    }
    const proton = await ProtonAccount.create({
      userId: user.id,
      email: 'ada@proton.example',
      secrets: {} as never,
      bridgePassword: 'x',
      state,
      signedOut: false,
    })
    assert.isNotEmpty(await leaked())
    const { updatedAt } = await Message.findOrFail(stored!.id)

    const phone = await Phone.create(client, user)
    const on = await phone.turnOn(client)
    assert.equal(on.body().encryption.left, 2)
    await drainBackground()

    assert.deepEqual(await leaked(), [])
    assert.deepEqual(await MailSealing.status(user.id), {
      available: true,
      keyId: phone.keys.id,
      left: 0,
    })
    // Being sealed isn't a change: devices don't take everything in again for it.
    const sealed = await Message.findOrFail(stored!.id)
    assert.equal(sealed.updatedAt?.toMillis(), updatedAt?.toMillis())
    const opened = await phone.open(await phone.show(client, stored!.id))
    assert.equal(opened.subject, 'Quarterly secret')
    assert.equal(opened.files[0].filename, 'map-of-the-garden.txt')
    // The bridge still knows the message, by everything but what's in it.
    await proton.refresh()
    assert.isTrue(proton.state.messages.m1.unread)
  })

  test('the same mail isn’t filed twice, and conversations stay together', async ({
    client,
    assert,
  }) => {
    const user = await person('ada@example.com', 'Ada Lovelace')
    const before = await arrive(user)
    const phone = await Phone.create(client, user)
    await phone.turnOn(client)
    await drainBackground()
    assert.isNull(await arrive(user))
    const reply = await arrive(
      user,
      secretMail(['References: <secret-id-1@example.org>']).replace(
        'Message-ID: <secret-id-1@',
        'Message-ID: <secret-id-9@'
      )
    )
    const message = await phone.show(client, reply!.id)
    assert.deepEqual(
      message.thread.map((m: { id: number }) => m.id),
      [before!.id]
    )
    assert.equal(await phone.listedAs(message.thread[0]), 'Quarterly secret')
  })

  test('rules, blocking and the vacation reply still work as mail arrives', async ({
    client,
    assert,
  }) => {
    const { user, phone } = await ada(client)
    await Rule.create({
      userId: user.id,
      name: 'Treasure',
      enabled: true,
      position: 1,
      match: 'all',
      stopProcessing: false,
      conditions: [{ field: 'body', op: 'contains', value: 'under the oak' }],
      actions: [{ type: 'star' }],
    })
    const settings = await MailSettings.for(user.id)
    await settings
      .merge({ userId: user.id, vacationEnabled: true, vacationContactsOnly: true })
      .save()
    const personal = secretMail().replace(/List-Unsubscribe.*\r\n/, '')
    const accountId = await accountOf(user)
    const file = (raw: string) =>
      storeRawMessage(user.id, Buffer.from(raw), {
        folder: 'inbox',
        source: 'imap',
        mailAccountId: accountId,
      })

    const first = await file(personal)
    await drainBackground()
    assert.isTrue(await stillHas(first!.id, 'isStarred'))
    // Only people Ada has written to get one, and Grace isn't one yet.
    assert.lengthOf(posted(), 0)

    await Contact.query().delete()
    const { default: ContactsService } = await import('#services/mail/contacts_service')
    await ContactsService.recordSent(user.id, [{ name: '', address: 'grace@example.org' }])
    await file(personal.replace('secret-id-1', 'secret-id-3'))
    await drainBackground()
    assert.deepEqual(posted()[0].to, ['grace@example.org'])
    await file(personal.replace('secret-id-1', 'secret-id-4'))
    await drainBackground()
    assert.lengthOf(posted(), 1)
    assert.deepEqual(await leaked(), [])

    // The rule for a blocked sender needs their address, from the device.
    const { from } = await phone.head(await phone.show(client, first!.id))
    const block = await call(client, user, null, 'post', `/api/mail/messages/${first!.id}/block`, {
      address: from!.address,
    })
    block.assertBodyContains({ rule: { name: 'Block grace@example.org' } })
    const blocked = await file(personal.replace('secret-id-1', 'secret-id-5'))
    await drainBackground()
    assert.equal(await stillHas(blocked!.id, 'folder'), 'junk')
  })

  test('a reply is written, given a file and sent, with only its own keys', async ({
    client,
    assert,
  }) => {
    const { user, phone } = await ada(client)
    const original = await phone.show(client, (await arrive(user))!.id)
    await drainBackground()

    // Quoting it takes its key; an older app that doesn't send one is told.
    const refused = await call(client, user, null, 'post', '/api/mail/drafts', {
      replyTo: original.id,
    })
    refused.assertStatus(409)
    refused.assertBodyContains({ code: 'E_MAIL_SEALED' })
    const wrong = await call(client, user, null, 'post', '/api/mail/drafts', {
      replyTo: original.id,
      keys: { message: toB64(randomBytes(32)) },
    })
    wrong.assertStatus(409)

    const onlyMessage = { message: phone.release(original).message }
    const created = await call(client, user, null, 'post', '/api/mail/drafts', {
      replyTo: original.id,
      keys: onlyMessage,
    })
    created.assertStatus(201)
    let draft = created.body().message
    let opened = await phone.open(draft)
    assert.equal(opened.subject, 'Re: Quarterly secret')
    assert.include(opened.text, '> the treasure is under the oak')
    assert.equal(opened.inReplyTo, '<secret-id-1@example.org>')

    // Saved as it's written: the key stays the same for as long as it's a draft.
    const saved = await call(client, user, null, 'put', `/api/mail/drafts/${draft.id}`, {
      keys: phone.release(draft),
      html: '<div>I will <b>bring a spade</b></div>',
    })
    saved.assertStatus(200)
    assert.deepEqual(phone.release(saved.body().message), phone.release(draft))
    draft = saved.body().message
    assert.notInclude(await databaseText(), 'bring a spade')

    const attached = await client
      .post(`/api/mail/drafts/${draft.id}/attachments`)
      .file('file', Buffer.from('dig here'), { filename: 'map-of-the-garden.txt' })
      .loginAs(user)
      .accept('json')
      .withCsrfToken()
    attached.assertStatus(201)
    assert.equal(attached.body().attachment.filename, 'map-of-the-garden.txt')
    draft = await phone.show(client, draft.id)
    assert.equal(await phone.fileNameIn(draft), 'map-of-the-garden.txt')
    assert.deepEqual(await leaked(), [])

    const sent = await call(client, user, null, 'post', `/api/mail/drafts/${draft.id}/send`, {
      keys: phone.release(draft),
    })
    sent.assertStatus(200)
    await drainBackground()
    assert.lengthOf(posted(), 1)
    assert.deepEqual(posted()[0].to, ['grace@example.org'])
    assert.include(posted()[0].raw.toString(), 'bring a spade')
    assert.include(posted()[0].raw.toString(), 'map-of-the-garden.txt')
    opened = await phone.open(sent.body().message)
    assert.equal(sent.body().message.folder, 'sent')
    assert.equal(opened.from!.address, 'ada@example.com')
    assert.deepEqual(await leaked(), [])
  })

  test('send later keeps the message’s keys until it’s sent or called back, and no longer', async ({
    client,
    assert,
  }) => {
    const { user, phone } = await ada(client)
    const write = async () => {
      const created = await call(client, user, null, 'post', '/api/mail/drafts', {
        to: 'grace@example.org',
        subject: 'Quarterly secret',
        html: '<div>the treasure is under the oak</div>',
      })
      const id = created.body().message.id
      await client
        .post(`/api/mail/drafts/${id}/attachments`)
        .file('file', Buffer.from('dig here'), { filename: 'map-of-the-garden.txt' })
        .loginAs(user)
        .accept('json')
        .withCsrfToken()
      const draft = await phone.show(client, id)
      const later = await call(client, user, null, 'post', `/api/mail/drafts/${id}/send`, {
        keys: phone.release(draft),
        sendAt: DateTime.now().plus({ hours: 1 }).toISO(),
      })
      later.assertStatus(200)
      return { id, keys: phone.release(draft) }
    }
    const opensStill = async (id: number, keys: ItemKeys) => {
      const message = await Message.query().where('id', id).preload('attachments').firstOrFail()
      const key = (value: string): Bytes => new Uint8Array(Buffer.from(value, 'base64url'))
      const tries = [
        openJson(key(keys.message), 'head', message.sealedHead!),
        ...message.attachments.map((file) =>
          openJson(key(keys.files![file.id]), 'meta', file.sealedMeta!)
        ),
      ]
      const results = await Promise.allSettled(tries)
      return results.map((result) => result.status === 'fulfilled')
    }

    const one = await write()
    assert.deepEqual(await opensStill(one.id, one.keys), [true, true])
    assert.isNotNull(await stillHas(one.id, 'releasedKeys'))
    assert.deepEqual(await leaked(), [])
    const undone = await call(
      client,
      user,
      null,
      'post',
      `/api/mail/messages/${one.id}/cancel-send`
    )
    undone.assertStatus(200)
    assert.equal(await phone.subjectOf(undone.body().message), 'Quarterly secret')
    assert.equal(await phone.fileNameIn(undone.body().message), 'map-of-the-garden.txt')
    assert.isNull(await stillHas(one.id, 'releasedKeys'))
    // The keys that were kept with it open nothing of it now.
    assert.deepEqual(await opensStill(one.id, one.keys), [false, false])

    const two = await write()
    const { sent } = await Scheduler.runDue(DateTime.now().plus({ hours: 2 }))
    assert.equal(sent, 1)
    assert.include(posted()[0].raw.toString(), 'treasure')
    const stored = await Message.findOrFail(two.id)
    assert.equal(stored.folder, 'sent')
    assert.isNull(stored.releasedKeys)
    assert.deepEqual(await opensStill(two.id, two.keys), [false, false])
    assert.equal(await phone.fileNameIn(await phone.show(client, two.id)), 'map-of-the-garden.txt')
    assert.deepEqual(await leaked(), [])

    // One that can't be sent comes back to Drafts, whole.
    const three = await write()
    await sendThrough(1)
    await Scheduler.runDue(DateTime.now().plus({ hours: 2 }))
    const failed = await phone.show(client, three.id)
    assert.equal(failed.folder, 'drafts')
    assert.match(failed.sendError, /send/i)
    assert.equal(await phone.subjectOf(failed), 'Quarterly secret')
  })

  test('mail that was waiting to be sent when encryption came on still goes', async ({
    client,
    assert,
  }) => {
    const user = await person('ada@example.com', 'Ada Lovelace')
    const created = await call(client, user, null, 'post', '/api/mail/drafts', {
      to: 'grace@example.org',
      subject: 'Quarterly secret',
    })
    const id = created.body().message.id
    const later = await call(client, user, null, 'post', `/api/mail/drafts/${id}/send`, {
      sendAt: DateTime.now().plus({ hours: 1 }).toISO(),
    })
    later.assertStatus(200)
    const phone = await Phone.create(client, user)
    await phone.turnOn(client)
    await drainBackground()
    assert.deepEqual(await leaked(), [])
    await Scheduler.runDue(DateTime.now().plus({ hours: 2 }))
    assert.lengthOf(posted(), 1)
    assert.equal(await phone.subjectOf(await phone.show(client, id)), 'Quarterly secret')
  })

  test('forwarding, .eml files and unsubscribing take that message’s keys', async ({
    client,
    assert,
  }) => {
    const { user, phone } = await ada(client)
    const message = await phone.show(
      client,
      (await storeRawMessage(user.id, secretMail(), {
        folder: 'inbox',
        source: 'imap',
        mailAccountId: await accountOf(user),
      }))!.id
    )
    const keys = phone.release(message)
    const at = `/api/mail/messages/${message.id}`

    const forward = await call(client, user, null, 'post', '/api/mail/drafts', {
      replyTo: message.id,
      mode: 'forward',
      keys,
    })
    forward.assertStatus(201)
    const opened = await phone.open(forward.body().message)
    assert.equal(opened.subject, 'Fwd: Quarterly secret')
    assert.equal(opened.files[0].filename, 'map-of-the-garden.txt')

    const again = await call(client, user, null, 'post', `${at}/edit-as-new`, { keys })
    again.assertStatus(201)
    assert.equal(await phone.subjectOf(again.body().message), 'Quarterly secret')

    const locked = await call(client, user, null, 'get', `${at}/eml`)
    locked.assertStatus(409)
    const eml = await call(client, user, null, 'post', `${at}/eml`, { keys })
    eml.assertStatus(200)
    assert.include(String(eml.text()), 'Subject: Quarterly secret')

    const left = await call(client, user, null, 'post', `${at}/unsubscribe`, { keys })
    left.assertStatus(200)
    assert.deepEqual(posted()[0].to, ['leave@list.example'])
    assert.deepEqual(await leaked(), [])
  })

  test('changing where it is or how it’s marked never needs a key', async ({ client, assert }) => {
    const { user, phone } = await ada(client)
    const { id } = (await arrive(user))!
    await drainBackground()
    for (const change of [{ isStarred: true }, { folder: 'archive' }]) {
      const response = await call(
        client,
        user,
        null,
        'patch' as never,
        `/api/mail/messages/${id}`,
        change
      )
      response.assertStatus(200)
      assert.equal(await phone.listedAs(response.body().message), 'Quarterly secret')
    }
    const bulk = await call(client, user, null, 'post', '/api/mail/messages/bulk', {
      ids: [id],
      action: 'delete',
    })
    bulk.assertBodyContains({ changed: 1 })
    assert.deepEqual(await leaked(), [])
  })

  test('devices get what they need to search, and to run a rule on what’s here', async ({
    client,
    assert,
  }) => {
    const { user, phone } = await ada(client)
    const { id } = (await arrive(user))!
    await drainBackground()
    const feed = await call(client, user, null, 'get', '/api/mail/search/changes')
    const [found] = feed.body().messages
    const { text } = await openJson<SealedText>(phone.item(found.sealed), 'text', found.sealed.text)
    assert.include(text, 'treasure')
    assert.equal(found.text, '')
    // The server finds nothing itself.
    const search = await call(client, user, null, 'get', '/api/mail/messages?folder=inbox&q=secret')
    assert.lengthOf(search.body().messages, 0)
    const contacts = await call(client, user, null, 'get', '/api/mail/contacts?q=grace')
    assert.deepEqual(contacts.body().contacts, [])

    const rule = await Rule.create({
      userId: user.id,
      name: 'Treasure',
      enabled: true,
      position: 1,
      match: 'all',
      stopProcessing: false,
      conditions: [{ field: 'subject', op: 'contains', value: 'secret' }],
      actions: [{ type: 'move', folder: 'archive' }],
    })
    const run = await call(client, user, null, 'post', `/api/mail/rules/${rule.id}/run`)
    run.assertStatus(409)
    const inbox = await call(client, user, null, 'get', '/api/mail/rules/inbox')
    assert.equal(await phone.listedAs(inbox.body().messages[0]), 'Quarterly secret')
    assert.isFalse(inbox.body().hasMore)
    const apply = await call(client, user, null, 'post', `/api/mail/rules/${rule.id}/apply`, {
      ids: [id],
    })
    apply.assertBodyContains({ changed: 1 })
    assert.equal(await stillHas(id, 'folder'), 'archive')
  })

  test('what the iPhone fetches ahead is sealed too', async ({ client, assert }) => {
    const { user, phone } = await ada(client)
    await arrive(user)
    await drainBackground()
    const ready = await readyMail(user.id)
    const text = JSON.stringify(ready)
    assert.deepEqual(
      SECRETS.filter((secret) => text.includes(secret)),
      []
    )
    assert.equal(ready.state.mail.encryption.keyId, phone.keys.id)
    assert.equal(await phone.subjectOf(ready.messages[0] as never), 'Quarterly secret')
  })

  test('only a key the account signed is taken, and another only to start over', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await person('ada@example.com', 'Ada Lovelace')
    const imap = await startImapServer([{ raw: secretMail() }])
    cleanup(() => imap.close())
    await MailAccount.query().where('userId', user.id).update({
      imapHost: '127.0.0.1',
      imapPort: imap.port,
      imapSecure: false,
      imapUsername: 'testuser',
    })
    const account = await MailAccount.findByOrFail('userId', user.id)
    await account.merge({ imapPassword: 'testpass' }).save()

    const phone = await Phone.create(client, user)
    const stranger = await Phone.create(client, await person('eve@example.com', 'Eve Adams'))
    const forged = await call(client, user, null, 'put', '/api/mail/encryption', {
      publicKey: stranger.keys.public,
      signature: signMailKey(
        (stranger as any).device.local.identity.secrets,
        String(user.id),
        stranger.keys.public
      ),
    })
    forged.assertStatus(422)
    assert.isFalse(await MailSealing.on(user.id))

    await phone.turnOn(client)
    await call(client, user, null, 'post', '/api/mail/sync')
    await drainBackground()
    const [first] = await Message.query().where('userId', user.id)

    // Their encryption was reset: what's here can't be opened, and comes again.
    const later = phone.reset()
    const refused = await later.turnOn(client)
    refused.assertStatus(409)
    assert.isNotNull(await Message.find(first.id))
    const replaced = await later.turnOn(client, { replace: true })
    replaced.assertStatus(200)
    await drainBackground()
    const [again] = await Message.query().where('userId', user.id)
    assert.notEqual(again.id, first.id)
    assert.equal(await later.subjectOf(await later.show(client, again.id)), 'Quarterly secret')
  })

  test('a mailbox promised as encrypted isn’t added until it would be', async ({
    client,
    assert,
  }) => {
    const user = await person('ada@example.com', 'Ada Lovelace')
    const add = () =>
      call(client, user, null, 'post', '/api/mail/accounts', {
        emailAddress: 'second@example.com',
        smtpHost: '127.0.0.1',
        smtpPort: 25,
        encrypted: true,
      })
    const early = await add()
    early.assertStatus(409)
    const phone = await Phone.create(client, user)
    await phone.turnOn(client)
    const added = await add()
    added.assertStatus(201)
    assert.equal(added.body().account.emailAddress, 'second@example.com')
  })

  test('nothing sealed can be overwritten by code that couldn’t read it', async ({
    client,
    assert,
  }) => {
    const { user } = await ada(client)
    const { id } = (await arrive(user))!
    await drainBackground()
    const message = await Message.findOrFail(id)
    message.subject = 'Something else'
    await assert.rejects(() => message.save())
    const file = await Attachment.findByOrFail('messageId', id)
    file.filename = 'other.txt'
    await assert.rejects(() => file.save())
  })
})
