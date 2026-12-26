import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import type { Folder } from '#shared/mail/folders'
import { freshMail, localUser, person } from '#tests/email_helpers'

/**
 * Settings → Email → Accounts: "Show in the Inbox" and "Notify me about its
 * new mail", each on its own for every mailbox.
 */
test.group('Each mailbox’s switches', (group) => {
  freshMail(group)

  /** One user with two mailboxes and a message in each Inbox, plus one of a removed account. */
  async function twoMailboxes() {
    const user = await localUser({ account: false })
    const open = (emailAddress: string) => MailAccount.create({ userId: user.id, emailAddress })
    const main = await open('ada@example.com')
    const junk = await open('ada.offers@example.com')
    let minute = 0
    const arrive = (subject: string, account: MailAccount | null, folder: Folder = 'inbox') =>
      Message.create({
        userId: user.id,
        mailAccountId: account?.id ?? null,
        folder,
        subject,
        textBody: 'Hello',
        snippet: '',
        to: [],
        cc: [],
        bcc: [],
        replyTo: [],
        isRead: false,
        source: 'imap',
        date: DateTime.now().plus({ minutes: ++minute }),
      })
    await arrive('Lunch', main)
    await arrive('Sale', junk)
    await arrive('Old', null)
    return { user, main, junk, arrive }
  }

  const change = (client: ApiClient, account: MailAccount, switches: object) =>
    client
      .put(`/api/mail/accounts/${account.id}`)
      .json({ emailAddress: account.emailAddress, ...switches })
      .withCsrfToken()

  async function listed(client: ApiClient, query: Record<string, string | number | boolean>) {
    const response = await client.get('/api/mail/messages').qs(query)
    response.assertStatus(200)
    return response.body().messages.map((m: { subject: string }) => m.subject)
  }

  test('both are on until changed, for new accounts too', async ({ client, assert }) => {
    const { main } = await twoMailboxes()
    const added = await client
      .post('/api/mail/accounts')
      .json({ emailAddress: 'ada.new@example.com' })
      .withCsrfToken()
    assert.deepInclude(added.body().account, { inUnifiedInbox: true, notify: true })
    assert.deepEqual(await listed(client, { folder: 'inbox' }), ['Old', 'Sale', 'Lunch'])
    assert.deepEqual(await listed(client, { folder: 'inbox', notify: true }), [
      'Old',
      'Sale',
      'Lunch',
    ])

    // Changing something else leaves them as they are.
    await change(client, main, { inUnifiedInbox: false, notify: false })
    const renamed = await change(client, main, { displayName: 'Ada' })
    assert.deepInclude(renamed.body().account, { inUnifiedInbox: false, notify: false })
  })

  test('left out of the Inbox, it opens on its own, with its own count', async ({
    client,
    assert,
  }) => {
    const { main, junk, arrive } = await twoMailboxes()
    await arrive('Receipt', junk, 'archive')
    const changed = await change(client, junk, { inUnifiedInbox: false })
    assert.deepInclude(changed.body().account, { inUnifiedInbox: false, notify: true })

    assert.deepEqual(await listed(client, { folder: 'inbox' }), ['Old', 'Lunch'])
    assert.deepEqual(await listed(client, { folder: 'inbox', q: 'Sale' }), [])
    assert.deepEqual(await listed(client, { folder: 'inbox', account: junk.id }), ['Sale'])
    assert.deepEqual(await listed(client, { folder: 'inbox', account: junk.id, q: 'Sal' }), [
      'Sale',
    ])
    assert.deepEqual(await listed(client, { folder: 'inbox', account: main.id }), ['Lunch'])
    // The other folders still hold every mailbox's mail.
    assert.deepEqual(await listed(client, { folder: 'archive' }), ['Receipt'])

    const counts = await client.get('/api/mail/folders')
    assert.deepEqual(counts.body().folders.inbox, { total: 2, unread: 2 })
    assert.deepEqual(counts.body().folders.archive, { total: 1, unread: 1 })
    assert.deepEqual(counts.body().mailboxes, {
      [main.id]: { total: 1, unread: 1 },
      [junk.id]: { total: 1, unread: 1 },
    })
    const state = await client.get('/api/mail/state')
    assert.deepEqual(
      state.body().mail.accounts.map((a: any) => [a.id, a.inUnifiedInbox, a.notify]),
      [
        [main.id, true, true],
        [junk.id, false, true],
      ]
    )

    // On again: it's all back.
    await change(client, junk, { inUnifiedInbox: true })
    assert.deepEqual(await listed(client, { folder: 'inbox' }), ['Old', 'Sale', 'Lunch'])
  })

  test('notifying doesn’t depend on being in the Inbox', async ({ client, assert }) => {
    const { main, junk } = await twoMailboxes()
    await change(client, junk, { inUnifiedInbox: false })
    await change(client, main, { notify: false })
    assert.deepEqual(await listed(client, { folder: 'inbox', notify: true }), ['Old', 'Sale'])
    assert.deepEqual(await listed(client, { folder: 'inbox' }), ['Old', 'Lunch'])
  })

  test('marking all as read changes only what’s listed', async ({ client, assert }) => {
    const { junk } = await twoMailboxes()
    await change(client, junk, { inUnifiedInbox: false })
    const inbox = await client.post('/api/mail/folders/inbox/read').withCsrfToken()
    assert.equal(inbox.body().changed, 2)
    const sale = await Message.findByOrFail('subject', 'Sale')
    assert.isFalse(sale.isRead)

    const its = await client
      .post('/api/mail/folders/inbox/read')
      .qs({ account: junk.id })
      .withCsrfToken()
    assert.equal(its.body().changed, 1)
    await sale.refresh()
    assert.isTrue(sale.isRead)
  })

  test('removing one that’s left out doesn’t bring its mail into the Inbox', async ({
    client,
    assert,
  }) => {
    const { main, junk } = await twoMailboxes()
    await change(client, junk, { inUnifiedInbox: false })
    await client.delete(`/api/mail/accounts/${junk.id}`).withCsrfToken()
    assert.deepEqual(await listed(client, { folder: 'inbox' }), ['Old', 'Lunch'])
    assert.deepEqual(await listed(client, { folder: 'archive' }), ['Sale'])
    // One that was in the Inbox leaves its mail there, as before.
    await client.delete(`/api/mail/accounts/${main.id}`).withCsrfToken()
    assert.deepEqual(await listed(client, { folder: 'inbox' }), ['Old', 'Lunch'])
  })

  test('Gmail, Microsoft and Proton accounts have them too', async ({ client, assert }) => {
    const { junk } = await twoMailboxes()
    await junk.merge({ provider: 'google' }).save()
    const changed = await change(client, junk, { inUnifiedInbox: false, notify: false })
    assert.deepInclude(changed.body().account, { inUnifiedInbox: false, notify: false })
  })

  test('someone else’s mailbox is neither shown nor changed', async ({ client, assert }) => {
    await twoMailboxes()
    const bob = await person('bob@example.com')
    const his = await MailAccount.findByOrFail('userId', bob.id)
    await Message.create({
      userId: bob.id,
      mailAccountId: his.id,
      folder: 'inbox',
      subject: 'Private',
      textBody: '',
      snippet: '',
      to: [],
      cc: [],
      bcc: [],
      replyTo: [],
      isRead: false,
      source: 'imap',
      date: DateTime.now(),
    })
    assert.deepEqual(await listed(client, { folder: 'inbox', account: his.id }), [])
    const read = await client
      .post('/api/mail/folders/inbox/read')
      .qs({ account: his.id })
      .withCsrfToken()
    assert.equal(read.body().changed, 0)
    const refused = await change(client, his, { inUnifiedInbox: false })
    refused.assertStatus(404)
  })
})
