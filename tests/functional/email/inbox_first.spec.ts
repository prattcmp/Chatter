import { test } from '@japa/runner'
import CustomFolder from '#models/mail/custom_folder'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import MailSyncService from '#services/mail/mail_sync_service'
import { api, pluck } from '#tests/api'
import { freshMail, localUser } from '#tests/email_helpers'
import { imapAccount, rawMessage, startImapServer } from '#tests/imap'

/** Asking for all folders. Signing in asks for none, to learn how they're named. */
const LISTING = /LIST .*\*/

/** Someone pulling the list down waits for the Inbox, not for everything else. */
test.group('Checking for mail, the Inbox first', (group) => {
  freshMail(group)

  type Cleanup = (work: () => void | Promise<void>) => void

  async function mailbox(cleanup: Cleanup, userId: number, emailAddress = 'ada@example.com') {
    const imap = await startImapServer([{ raw: rawMessage(1) }], {
      Archive: { specialUse: '\\Archive' },
      Work: {},
    })
    cleanup(() => imap.close())
    const { id } = await MailAccount.create({ userId, ...imapAccount(imap.port), emailAddress })
    const account = await MailAccount.findOrFail(id)
    await MailSyncService.sync(account)
    return { imap, account }
  }

  const subjects = async (folder: string) =>
    pluck(await Message.query().where('folder', folder).orderBy('id'), 'subject')

  test('answers once the Inbox is up to date, and the rest goes on', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    const { imap, account } = await mailbox(cleanup, user.id)
    imap.deliver(rawMessage(2))
    imap.deliver(rawMessage(3), 'Archive')
    const { reached, letThrough } = imap.hold(/EXAMINE "?Archive/)

    const first = await api(client).post('/api/mail/sync', { inbox: true })
    first.assertStatus(200)
    first.assertBodyContains({ fetched: 1, error: null, configured: true, more: true })
    assert.deepEqual(await subjects('inbox'), ['Outside message 1', 'Outside message 2'])
    await reached
    assert.deepEqual(await subjects('archive'), [])
    assert.isTrue(MailSyncService.syncing(account.id))

    const rest = api(client).get('/api/mail/sync')
    letThrough()
    const response = await rest
    response.assertBodyContains({ error: null, more: false })
    assert.deepEqual(await subjects('archive'), ['Outside message 3'])

    // With nothing under way, it starts nothing.
    imap.deliver(rawMessage(4))
    const none = await api(client).get('/api/mail/sync')
    none.assertBodyContains({ fetched: 0, more: false })
    assert.lengthOf(await subjects('inbox'), 2)
  })

  test('with another folder open, it waits for that one too', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    const { imap, account } = await mailbox(cleanup, user.id)
    const work = await CustomFolder.findByOrFail('name', 'Work')
    imap.deliver(rawMessage(2))
    imap.deliver(rawMessage(3), 'Archive')
    imap.deliver(rawMessage(4), 'Work')
    const archived = await api(client).post('/api/mail/sync', { inbox: true, open: 'archive' })
    archived.assertBodyContains({ fetched: 2, error: null })
    assert.deepEqual(await subjects('archive'), ['Outside message 3'])
    await MailSyncService.settled(account.id)

    // Asked for while the rest is going on, the folder is looked at again, too.
    const { reached, letThrough } = imap.hold(LISTING)
    await MailSyncService.syncInbox(account)
    await reached
    imap.deliver(rawMessage(5), 'Work')
    const again = MailSyncService.syncInbox(account, `folder-${work.id}`)
    letThrough()
    const { fetched } = await again
    assert.equal(fetched, 1)
    assert.deepEqual(await subjects('custom'), ['Outside message 4', 'Outside message 5'])
    await MailSyncService.settled(account.id)
  })

  test('asked again during the rest, it looks in the Inbox again', async ({ assert, cleanup }) => {
    const user = await localUser({ account: false })
    const { imap, account } = await mailbox(cleanup, user.id)
    const { reached, letThrough } = imap.hold(/EXAMINE "?Archive/)
    const first = await MailSyncService.syncInbox(account)
    assert.deepEqual(first, { fetched: 0, error: null, more: true })
    await reached

    imap.deliver(rawMessage(2))
    const again = MailSyncService.syncInbox(account)
    letThrough()
    assert.deepEqual(await again, { fetched: 1, error: null, more: true })
    assert.deepEqual(await subjects('inbox'), ['Outside message 1', 'Outside message 2'])
    await MailSyncService.settled(account.id)

    // Also right after the last look, while the same folder is open.
    const { reached: listing, letThrough: go } = imap.hold(LISTING)
    await MailSyncService.syncInbox(account)
    await listing
    imap.deliver(rawMessage(3))
    const third = MailSyncService.syncInbox(account)
    go()
    const { fetched } = await third
    assert.equal(fetched, 1)
    await MailSyncService.settled(account.id)
  })

  test('a slow mailbox doesn’t hold up the others, and mail to both comes in once', async ({
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    const slow = await mailbox(cleanup, user.id)
    const quick = await mailbox(cleanup, user.id, 'ada@example.net')
    slow.imap.deliver(rawMessage(2))
    quick.imap.deliver(rawMessage(3))
    const { reached, letThrough } = slow.imap.hold(/EXAMINE/)
    const all = MailSyncService.syncUser(user.id, { inbox: true })
    await reached
    const { error } = await MailSyncService.syncInbox(quick.account)
    assert.isNull(error)
    assert.include(await subjects('inbox'), 'Outside message 3')
    letThrough()
    assert.containSubset(await all, { accounts: 2, fetched: 2, errors: [], more: true })
    await MailSyncService.restOf(user.id, 10_000)

    for (const { imap } of [slow, quick]) imap.deliver(rawMessage(4))
    const { fetched } = await MailSyncService.syncUser(user.id)
    assert.equal(fetched, 1)
    const inbox = await subjects('inbox')
    assert.lengthOf(
      inbox.filter((subject) => subject === 'Outside message 4'),
      1
    )
  })

  test('says what went wrong at once', async ({ client, assert, cleanup }) => {
    const user = await localUser({ account: false })
    const { imap, account } = await mailbox(cleanup, user.id)
    for (const command of [/EXAMINE/, /UID SEARCH/]) {
      imap.drop(command, 'reset')
      const response = await api(client).post('/api/mail/sync', { inbox: true })
      response.assertStatus(502)
      assert.match(response.body().error, /connection to the incoming server was lost/)
      await MailSyncService.settled(account.id)
    }
  })
})
