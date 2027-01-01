import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import type { Post } from '#shared/mail/device/engine'
import { runMailJob } from '#shared/mail/device/jobs'
import { keysToText } from '#shared/mail/vault/seal'
import { nodeHost } from '#tests/device_host'
import { overrideConfig, resetDatabase } from '#tests/helpers'
import { rawMessage, startImapServer } from '#tests/imap'
import { phoneEngine } from '#tests/phone_engine'
import {
  PrivateDevice,
  SECRETS,
  accessTo,
  databaseText,
  secretMail,
  smtpWithTrouble,
} from '#tests/private_mail'

type Folders = Parameters<typeof startImapServer>[1]

const FOLDERS: Folders = {
  Sent: { specialUse: '\\Sent' },
  Trash: { specialUse: '\\Trash' },
  Archive: { specialUse: '\\Archive' },
  Junk: { specialUse: '\\Junk' },
}

/** What an app tells its engine when someone pulls the list down during a longer turn. */
const hurry = (device: PrivateDevice, box: number) => {
  const job = { kind: 'hurry' as const, mailbox: device.vault.nameOf(box)! }
  return runMailJob(nodeHost().host, async () => device.vault, {}, job)
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)

test.group('Private mail', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  async function ada(
    cleanup: (work: () => void | Promise<void>) => void,
    messages: string[] = [],
    folders = FOLDERS
  ) {
    const imap = await startImapServer(
      messages.map((raw) => ({ raw })),
      folders,
      { tls: true }
    )
    cleanup(() => imap.close())
    const smtp = await smtpWithTrouble()
    cleanup(() => smtp.close())
    const laptop = await PrivateDevice.open()
    const box = laptop.settings.addMailbox('ada@example.com', 'imap')
    await laptop.sync()
    const phone = await PrivateDevice.open(laptop)
    const access = accessTo(imap, smtp)
    const turn = async (device: PrivateDevice, options = {}) => {
      const outcome = await device.turn(box, access, options)
      if (outcome.problem) throw new Error(outcome.problem)
      return outcome
    }
    return { imap, smtp, laptop, phone, box, access, turn }
  }

  test('one device brings mail in, the others show it, and the server can’t tell a thing', async ({
    assert,
    cleanup,
  }) => {
    const { imap, laptop, phone, turn, box } = await ada(cleanup)
    await turn(laptop)
    imap.deliver(secretMail())
    const { fetched } = await turn(laptop)
    assert.equal(fetched, 1)
    assert.deepEqual(laptop.subjects('inbox'), ['Quarterly secret'])

    await phone.sync()
    const [listed] = phone.mail.list({ folder: 'inbox' }).messages
    assert.containSubset(listed, {
      from: { name: 'Grace Hopper', address: 'grace@example.org' },
      isRead: false,
      hasAttachments: true,
      mailAccountId: box,
    })
    const message = await phone.mail.show(listed.id)
    assert.include(message.html!, 'under the oak')
    assert.equal(message.attachments[0].filename, 'map-of-the-garden.txt')
    assert.deepEqual(message.unsubscribe, { method: 'email', target: 'leave@list.example' })
    const file = await phone.mail.attachment(message.attachments[0].id)
    assert.equal(Buffer.from(file.content).toString(), 'dig here')
    assert.equal(phone.mail.folders().folders.inbox.unread, 0)

    const text = await databaseText()
    assert.deepEqual(
      SECRETS.filter((secret) => text.includes(secret)),
      []
    )
    // Nothing of it in the tables that mail the server keeps is in, either.
    for (const table of ['mail_accounts', 'mail_messages', 'mail_account_folders']) {
      assert.lengthOf(await db.from(table), 0, table)
    }
    // Every id is 32 bytes, and every size one of a few.
    for (const { key, body } of await db.from('vault_items')) {
      assert.match(key, /^[\w-]{43}$/)
      assert.oneOf(body.length % 4, [0, 2, 3])
    }
  })

  test('older mail comes in behind the newest, once, however many devices are at it', async ({
    assert,
    cleanup,
  }) => {
    const { imap, laptop, phone, turn } = await ada(cleanup, range(1, 60).map(rawMessage))
    await Promise.all([turn(laptop, { older: true }), turn(phone, { older: true })])
    imap.deliver(rawMessage(61))
    await Promise.all([turn(laptop), turn(phone)])
    await laptop.sync()
    await phone.sync()
    for (const device of [laptop, phone]) {
      const { total } = device.mail.list({ folder: 'inbox' })
      assert.equal(total, 61)
    }
    assert.deepEqual(
      laptop.mail.ids().sort((a, b) => a - b),
      phone.mail.ids().sort((a, b) => a - b)
    )
    const again = await turn(phone, { older: true })
    assert.equal(again.fetched, 0)
  })

  test('someone waiting for the Inbox gets it alone, and a longer turn makes way', async ({
    assert,
    cleanup,
  }) => {
    const { imap, laptop, box, turn } = await ada(cleanup, range(1, 60).map(rawMessage))
    // While it brings in older mail, as the first of it goes to the vault.
    laptop.before = async (operation) => {
      if (operation !== 'vault/blobs/put') return
      laptop.before = null
      await hurry(laptop, box)
      imap.deliver(rawMessage(61))
      imap.deliver(rawMessage(62), 'Archive')
    }
    const cut = await turn(laptop, { older: true })
    assert.isTrue(cut.more)
    assert.isBelow(cut.fetched, 60)

    const { fetched, more } = await turn(laptop, { older: true, inbox: true })
    assert.deepEqual([fetched, more], [1, true])
    assert.include(laptop.subjects('inbox'), 'Outside message 61')
    assert.lengthOf(laptop.subjects('archive'), 0)

    // The next turn does all the rest.
    const rest = await turn(laptop, { older: true })
    assert.isFalse(rest.more)
    assert.equal(laptop.mail.list({ folder: 'inbox' }).total, 61)
    assert.deepEqual(laptop.subjects('archive'), ['Outside message 62'])
  })

  test('with another folder open, it’s that one too', async ({ assert, cleanup }) => {
    const folders = { ...FOLDERS, Garden: {} }
    const { imap, laptop, turn } = await ada(cleanup, [], folders)
    await turn(laptop)
    imap.deliver(rawMessage(1))
    for (const [n, path] of ['Archive', 'Garden', 'Junk'].entries()) {
      imap.deliver(rawMessage(n + 2), path)
    }
    const [{ id }] = laptop.settings.folders()
    const archive = await turn(laptop, { inbox: true, open: 'archive' })
    assert.equal(archive.fetched, 2)
    assert.deepEqual(laptop.subjects('archive'), ['Outside message 2'])
    const garden = await turn(laptop, { inbox: true, open: `folder-${id}` })
    assert.equal(garden.fetched, 1)
    assert.equal(laptop.settings.folders()[0].total, 1)
    assert.lengthOf(laptop.subjects('junk'), 0)
  })

  test('a message gone from the Inbox waits for the turn that looks everywhere', async ({
    assert,
    cleanup,
  }) => {
    const { imap, laptop, turn } = await ada(cleanup, [1, 2].map(rawMessage))
    await turn(laptop, { older: true })
    // Another mail app moved it.
    imap.remove('INBOX', 'Outside message 1')
    imap.deliver(rawMessage(1), 'Archive')
    await turn(laptop, { inbox: true })
    assert.lengthOf(laptop.subjects('inbox'), 2)
    await turn(laptop)
    assert.deepEqual(laptop.subjects('inbox'), ['Outside message 2'])
    assert.deepEqual(laptop.subjects('archive'), ['Outside message 1'])
  })

  test('what’s done in Chatter is done on the mail server, and the other way round', async ({
    assert,
    cleanup,
  }) => {
    const { imap, laptop, phone, turn } = await ada(cleanup, range(1, 4).map(rawMessage))
    await turn(laptop, { older: true })
    await phone.sync()

    // On the phone, which isn't signed in to the mailbox itself.
    const [first, second, third] = [1, 2, 3].map((n) => phone.find(`Outside message ${n}`).id)
    await phone.mail.update(first, { isRead: true, isStarred: true })
    await phone.mail.update(second, { folder: 'archive' })
    await phone.mail.remove(third)
    await phone.sync()
    await turn(laptop)
    const inbox = imap.contents('INBOX')
    assert.sameMembers(
      inbox.map(({ subject }) => subject),
      ['Outside message 1', 'Outside message 4']
    )
    assert.includeMembers(inbox.find(({ subject }) => subject.endsWith('1'))!.flags, [
      '\\Seen',
      '\\Flagged',
    ])
    assert.lengthOf(imap.contents('Archive'), 1)
    assert.lengthOf(imap.contents('Trash'), 1)

    // For good.
    await phone.sync()
    await phone.mail.remove(third)
    await phone.sync()
    await turn(laptop)
    assert.lengthOf(imap.contents('Trash'), 0)

    // Another mail app deletes one.
    imap.remove('INBOX', 'Outside message 4')
    await turn(laptop)
    await phone.sync()
    assert.deepEqual(phone.subjects('inbox'), ['Outside message 1'])
    assert.deepEqual(phone.subjects('archive'), ['Outside message 2'])
  })

  test('a message is sent once, from whichever device gets to it', async ({ assert, cleanup }) => {
    const { imap, smtp, laptop, phone, turn } = await ada(cleanup)
    await turn(laptop)
    const draft = await phone.writing.create({ to: 'grace@example.org, bob@example.org' })
    const file = {
      filename: 'plan.txt',
      contentType: 'text/plain',
      contentId: null,
      content: new TextEncoder().encode('step one'),
    }
    await phone.writing.attach(draft.id, file)
    await phone.writing.save(draft.id, { subject: 'Plans', html: '<p>See the <b>plan</b></p>' })
    await phone.writing.send(draft.id, { bcc: 'carol@example.org' })
    assert.equal(phone.find('Plans').sending, 'waiting')

    await Promise.all([turn(laptop), turn(phone), turn(laptop)])
    assert.lengthOf(smtp.taken, 1)
    assert.sameMembers(smtp.envelopes[0], [
      'grace@example.org',
      'bob@example.org',
      'carol@example.org',
    ])
    assert.notInclude(smtp.taken[0], 'carol')
    assert.include(smtp.taken[0], 'plan.txt')
    await phone.sync()
    await laptop.sync()
    assert.deepEqual(phone.subjects('sent'), ['Plans'])
    await turn(laptop)
    await turn(phone)
    assert.deepEqual(laptop.subjects('sent'), ['Plans'])
    assert.lengthOf(imap.contents('Sent'), 1)
  })

  test('the iPhone’s engine does the same, and picks up where it was after the app was closed', async ({
    assert,
    cleanup,
  }) => {
    const { imap, laptop, box, access } = await ada(cleanup, range(1, 3).map(rawMessage))
    const disk = { log: null as Uint8Array | null }
    const requests: { operation: string; body: any }[] = []
    const post: Post = async (operation, body) => {
      requests.push({ operation, body: JSON.parse(body) })
      const at = `http://${env.get('HOST')}:${env.get('PORT')}/m/${operation}`
      const headers = { 'Content-Type': 'application/json' }
      const response = await fetch(at, { method: 'POST', headers, body })
      return { status: response.status, body: await response.text() }
    }
    const turn = async (engine: Awaited<ReturnType<typeof phoneEngine>>) => {
      const mailbox = laptop.vault.nameOf(box)!
      const vault = keysToText(laptop.keys)
      const outcome = await engine.run({ kind: 'turn', mailbox, vault, access, older: true })
      assert.isNull(outcome.problem)
      return outcome
    }
    const engine = await phoneEngine(post, disk)
    await turn(engine)
    imap.deliver(secretMail())
    const fetchedBy = async (one: Parameters<typeof turn>[0]) => {
      const { fetched } = await turn(one)
      return fetched
    }
    assert.equal(await fetchedBy(engine), 1)
    await laptop.sync()
    assert.sameMembers(laptop.subjects('inbox'), [
      ...['Quarterly secret', 'Outside message 1', 'Outside message 2', 'Outside message 3'],
    ])
    const { html } = await laptop.mail.show(laptop.find('Quarterly secret').id)
    assert.include(html!, 'under the oak')

    const kept = Buffer.from(disk.log!).toString('latin1')
    assert.deepEqual(
      SECRETS.filter((secret) => kept.includes(secret)),
      []
    )
    const before = requests.length
    assert.equal(await fetchedBy(await phoneEngine(post, disk)), 0)
    const [first] = requests.slice(before)
    assert.equal(first.operation, 'vault/read')
    assert.isAbove(first.body.after, 0)
    // Cut short in the middle of writing: what was whole before that still counts.
    disk.log = disk.log!.slice(0, -10)
    assert.equal(await fetchedBy(await phoneEngine(post, disk)), 0)
  })

  test('each turn says how much is unread in the Inbox, for the iPhone’s icon', async ({
    assert,
    cleanup,
  }) => {
    const { imap, laptop, phone, box, access, turn } = await ada(
      cleanup,
      range(1, 4).map(rawMessage)
    )
    const unreadAfter = async (...args: Parameters<typeof turn>) => {
      const { unread } = await turn(...args)
      return unread
    }
    const inInbox = (device: PrivateDevice) => device.mail.folders().folders.inbox.unread
    assert.equal(await unreadAfter(phone, { older: true }), 4)

    // Read and archived on another device, and one more came.
    await laptop.sync()
    await laptop.mail.update(laptop.find('Outside message 1').id, { isRead: true })
    await laptop.mail.update(laptop.find('Outside message 2').id, { folder: 'archive' })
    await laptop.sync()
    imap.deliver(rawMessage(5))
    const unread = await unreadAfter(phone)
    assert.equal(unread, 3)
    assert.equal(unread, inInbox(phone), 'the same as the Email tab')

    // Mail in a mailbox left out of the Inbox isn't counted there either.
    phone.settings.changeMailbox(box, { inUnifiedInbox: false })
    assert.equal(await unreadAfter(phone), 0)
    assert.equal(inInbox(phone), 0)
    phone.settings.changeMailbox(box, { inUnifiedInbox: true })
    assert.equal(await unreadAfter(phone, { onlySend: true }), 3)

    // A mailbox that can't be reached doesn't change what's here.
    const wrong = { ...access, login: { user: 'ada', password: 'wrong' } }
    const failed = await phone.turn(box, wrong)
    assert.isNotNull(failed.problem)
    assert.equal(failed.unread, 3)
  })
})
