import { test } from '@japa/runner'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import Rule from '#models/mail/rule'
import { drainBackground } from '#services/mail/background'
import MailSyncService from '#services/mail/mail_sync_service'
import { backfillBatch } from '#shared/mail/server_folders'
import { freshMail, localUser } from '#tests/email_helpers'
import { startImapServer } from '#tests/imap'

/** A message in `box`, numbered `n`; later numbers are newer (a minute apart per number). */
function raw(box: string, n: number) {
  const date = new Date(Date.UTC(2026, 0, 1) + n * 60_000 + box.length * 1000)
  return [
    `From: ${box} sender <${box.toLowerCase()}${n}@example.org>`,
    'To: ada@example.com',
    `Subject: ${box} ${n}`,
    `Message-ID: <${box.toLowerCase()}-${n}@example.org>`,
    `Date: ${date.toUTCString()}`,
    '',
    `Body ${n}`,
  ].join('\r\n')
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)

const seed = (box: string, numbers: number[]) => numbers.map((n) => ({ raw: raw(box, n) }))

/** How many messages each folder holds here, and which (by number). */
async function held(folder: string) {
  const messages = await Message.query().where('folder', folder).orderBy('imapUid', 'desc')
  return messages.map((m) => Number(m.subject.split(' ').pop()))
}

async function account(port: number, keepCount: number | null) {
  const user = await localUser({ account: false })
  const made = await MailAccount.create({
    userId: user.id,
    emailAddress: 'ada@example.com',
    isDefault: true,
    imapHost: '127.0.0.1',
    imapPort: port,
    imapSecure: false,
    imapUsername: 'testuser',
    imapPassword: 'testpass',
    keepCount,
  })
  return MailAccount.findOrFail(made.id)
}

test.group('Older mail, newest first, in batches', (group) => {
  freshMail(group)

  test('the batches: the first 10, then 25, then 50 at a time', ({ assert }) => {
    assert.deepEqual([0, 9, 10, 34, 35, 85, 4000].map(backfillBatch), [10, 10, 25, 25, 50, 50, 50])
  })

  test('the first sync brings each folder’s newest 10; the rest follows in the background', async ({
    assert,
    cleanup,
  }) => {
    const imap = await startImapServer(seed('Inbox', range(1, 60)), {
      Sent: { specialUse: '\\Sent', messages: seed('Sent', range(1, 40)) },
      Junk: { specialUse: '\\Junk', messages: seed('Junk', range(1, 12)) },
      Receipts: { messages: seed('Receipts', range(1, 5)) },
    })
    cleanup(() => imap.close())
    const mailbox = await account(imap.port, 1000)

    const first = await MailSyncService.sync(mailbox)
    assert.equal(first.fetched, 10 + 10 + 10 + 5)
    assert.deepEqual(await held('inbox'), range(51, 60).reverse())
    assert.deepEqual(await held('sent'), range(31, 40).reverse())
    assert.deepEqual(await held('junk'), range(3, 12).reverse())
    assert.lengthOf(await held('custom'), 5)
    assert.isTrue(MailSyncService.backfilling(mailbox.id))

    await drainBackground()
    assert.deepEqual(await held('inbox'), range(1, 60).reverse())
    assert.deepEqual(await held('sent'), range(1, 40).reverse())
    assert.lengthOf(await held('junk'), 12)
    assert.isFalse(MailSyncService.backfilling(mailbox.id))

    // Nothing older is left: another sync brings nothing.
    const again = await MailSyncService.sync(mailbox)
    assert.equal(again.fetched, 0)
  })

  test('stops at exactly what the account keeps, across its folders', async ({
    assert,
    cleanup,
  }) => {
    const imap = await startImapServer(seed('Inbox', range(1, 60)), {
      Sent: { specialUse: '\\Sent', messages: seed('Sent', range(1, 40)) },
      Junk: { specialUse: '\\Junk', messages: seed('Junk', range(1, 12)) },
      Receipts: { messages: seed('Receipts', range(1, 5)) },
    })
    cleanup(() => imap.close())
    const mailbox = await account(imap.port, 30)

    await MailSyncService.sync(mailbox)
    await drainBackground()
    // Inbox, Sent, your own folders, then Junk: 10 + 10 + 5 + 5.
    assert.deepEqual(await held('inbox'), range(51, 60).reverse())
    assert.lengthOf(await held('sent'), 10)
    assert.lengthOf(await held('custom'), 5)
    assert.deepEqual(await held('junk'), range(8, 12).reverse())
    assert.equal(await MailSyncService.kept(mailbox.id), 30)
  })

  test('keeping fewer removes the oldest from Chatter only; keeping more brings them back', async ({
    assert,
    cleanup,
  }) => {
    const imap = await startImapServer(seed('Inbox', range(1, 40)))
    cleanup(() => imap.close())
    const mailbox = await account(imap.port, 30)
    await MailSyncService.sync(mailbox)
    await drainBackground()
    assert.deepEqual(await held('inbox'), range(11, 40).reverse())

    mailbox.keepCount = 12
    await mailbox.save()
    assert.equal(await MailSyncService.trimToKeep(mailbox), 18)
    assert.deepEqual(await held('inbox'), range(29, 40).reverse())
    // The mail server keeps them all.
    assert.lengthOf(imap.contents('INBOX'), 40)

    mailbox.keepCount = 30
    await mailbox.save()
    await MailSyncService.sync(mailbox)
    await drainBackground()
    assert.deepEqual(await held('inbox'), range(11, 40).reverse())
  })

  test('gaps in the numbering don’t shrink a batch', async ({ assert, cleanup }) => {
    // UIDs 1–49 and 281–300 are left; 50–280 were deleted long ago.
    const imap = await startImapServer(seed('Inbox', range(1, 300)))
    cleanup(() => imap.close())
    for (const n of range(50, 280)) imap.remove('INBOX', `Inbox ${n}`)
    const mailbox = await account(imap.port, 35)

    await MailSyncService.sync(mailbox)
    assert.deepEqual(await held('inbox'), range(291, 300).reverse())
    await drainBackground()
    // Then 25 more: the other 10 above the gap, and 15 below it.
    assert.deepEqual(await held('inbox'), [...range(35, 49), ...range(281, 300)].reverse())
  })

  test('older mail goes through no rules; new mail still does', async ({ assert, cleanup }) => {
    const imap = await startImapServer(seed('Inbox', range(1, 5)))
    cleanup(() => imap.close())
    const mailbox = await account(imap.port, 1000)
    await Rule.create({
      userId: mailbox.userId,
      name: 'Everything to Archive',
      enabled: true,
      position: 0,
      match: 'any',
      conditions: [{ field: 'subject', op: 'contains', value: 'Inbox' }],
      actions: [{ type: 'move', folder: 'archive' }],
      stopProcessing: false,
    })

    await MailSyncService.sync(mailbox)
    await drainBackground()
    assert.lengthOf(await held('inbox'), 5)

    imap.deliver(raw('Inbox', 6))
    await MailSyncService.sync(mailbox)
    await drainBackground()
    assert.deepEqual(await held('archive'), [6])
  })

  test('a message deleted on the server goes here too', async ({ assert, cleanup }) => {
    const imap = await startImapServer(seed('Inbox', range(1, 8)))
    cleanup(() => imap.close())
    const mailbox = await account(imap.port, 1000)
    await MailSyncService.sync(mailbox)
    await drainBackground()
    imap.remove('INBOX', 'Inbox 4')
    await MailSyncService.sync(mailbox)
    assert.deepEqual(await held('inbox'), [8, 7, 6, 5, 3, 2, 1])
  })

  test('Settings sees how far it has come, and changes how many to keep', async ({
    client,
    assert,
    cleanup,
  }) => {
    const imap = await startImapServer(seed('Inbox', range(1, 40)))
    cleanup(() => imap.close())
    const mailbox = await account(imap.port, 20)
    await MailSyncService.sync(mailbox)
    await drainBackground()

    const listed = await client.get('/api/mail/accounts').accept('json')
    const shown = listed.body().accounts[0]
    assert.equal(shown.keepCount, 20)
    assert.equal(shown.kept, 20)
    assert.isFalse(shown.backfilling)
    assert.isString(shown.oldestKept)

    const state = await client.get('/api/mail/state').accept('json')
    assert.isAbove(state.body().mail.storage.used, 0)
    assert.isAbove(state.body().mail.storage.limit, state.body().mail.storage.used)

    const form = {
      emailAddress: 'ada@example.com',
      imapHost: '127.0.0.1',
      imapPort: imap.port,
      imapSecure: false,
      imapUsername: 'testuser',
    }
    // Fewer: the oldest go at once (from Chatter only).
    const fewer = await client
      .put(`/api/mail/accounts/${mailbox.id}`)
      .json({ ...form, keepCount: 7 })
      .withCsrfToken()
    fewer.assertStatus(200)
    assert.equal(fewer.body().account.kept, 7)
    assert.deepEqual(await held('inbox'), range(34, 40).reverse())

    // All: older mail comes in, in the background.
    const all = await client
      .put(`/api/mail/accounts/${mailbox.id}`)
      .json({ ...form, keepCount: null })
      .withCsrfToken()
    assert.isNull(all.body().account.keepCount)
    assert.isTrue(all.body().account.backfilling)
    await drainBackground()
    assert.lengthOf(await held('inbox'), 40)

    const silly = await client
      .put(`/api/mail/accounts/${mailbox.id}`)
      .json({ ...form, keepCount: 0 })
      .accept('json')
      .withCsrfToken()
    silly.assertStatus(422)
  })
})
