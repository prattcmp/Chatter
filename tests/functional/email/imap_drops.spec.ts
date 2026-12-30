import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import MailAccount from '#models/mail/mail_account'
import MailResponder from '#models/mail/mail_responder'
import Message from '#models/mail/message'
import { drainBackground } from '#services/mail/background'
import { withImap } from '#services/mail/imap_connection'
import MailResponders from '#services/mail/mail_responders'
import MailSyncService from '#services/mail/mail_sync_service'
import { mailServerProblem } from '#services/mail/plain_errors'
import { api, pluck } from '#tests/api'
import { freshMail, localUser } from '#tests/email_helpers'
import { imapAccount, rawMessage, startImapServer } from '#tests/imap'
import { startSmtpServer } from '#tests/smtp'

/**
 * ImapFlow raises an 'error' event for a connection that's cut off or goes
 * quiet, and one nobody listens for ends the server. Here it fails the test.
 */
test.group('A mail server that drops the connection', (group) => {
  freshMail(group)

  async function mailbox(port: number) {
    const user = await localUser({ account: false })
    const account = await MailAccount.create({
      userId: user.id,
      isDefault: true,
      ...imapAccount(port),
    })
    return MailAccount.findOrFail(account.id)
  }

  test('fails that sync, which says so, and the next one brings the mail ({$self})')
    .with(['reset', 'close'] as const)
    .run(async ({ assert, cleanup }, how) => {
      const imap = await startImapServer([{ raw: rawMessage(1) }, { raw: rawMessage(2) }])
      cleanup(() => imap.close())
      const account = await mailbox(imap.port)

      for (const command of [/LIST/, /EXAMINE/, /UID SEARCH/, /UID FETCH/]) {
        imap.drop(command, how)
        const dropped = await MailSyncService.sync(account)
        assert.equal(dropped.fetched, 0, String(command))
        assert.match(dropped.error!, /connection to the incoming server was lost/)
        await account.refresh()
        assert.equal(account.lastSyncError, dropped.error)
        assert.isFalse(MailSyncService.syncing(account.id))
      }
      assert.lengthOf(await Message.all(), 0)

      assert.deepEqual(await MailSyncService.sync(account), { fetched: 2, error: null })

      // While checking what's already here, which ImapFlow answers with "refused".
      imap.drop(/UID SEARCH/, how)
      const checking = await MailSyncService.sync(account)
      assert.match(checking.error!, /was lost/)
      assert.lengthOf(await Message.all(), 2)

      // Once everything's done, saying goodbye: nothing was missed.
      imap.drop(/LOGOUT/, how)
      assert.deepEqual(await MailSyncService.sync(account), { fetched: 0, error: null })
    })

  test('one that stops answering is given up on', async ({ assert, cleanup }) => {
    const imap = await startImapServer([])
    cleanup(() => imap.close())
    const account = await mailbox(imap.port)

    imap.drop(/NOOP/, 'stall')
    const error = await withImap(account, async (client) => {
      // Not the whole minute.
      ;(client as any).socket.setTimeout(100)
      await client.noop()
    }).catch((reason) => reason)
    assert.match(mailServerProblem(error, 'incoming'), /too long/)

    // The next connection is a new one.
    const next = await MailSyncService.sync(account)
    assert.isNull(next.error)
  })

  test('a change made in Chatter isn’t taken as made', async ({ client, assert, cleanup }) => {
    const imap = await startImapServer([{ raw: rawMessage(1) }], {
      Archive: { specialUse: '\\Archive' },
    })
    cleanup(() => imap.close())
    const account = await mailbox(imap.port)
    await MailSyncService.sync(account)
    const message = await Message.firstOrFail()
    const uid = message.imapUid

    for (const [command, change] of [
      [/UID STORE/, { isRead: true }],
      [/UID MOVE/, { folder: 'archive' }],
    ] as const) {
      imap.drop(command, 'reset')
      const changed = await api(client).patch(`/api/mail/messages/${message.id}`, change)
      changed.assertStatus(200)
      await drainBackground()
      await account.refresh()
      assert.match(account.lastSyncError!, /^Couldn't make a change on the mail server: .*lost/)
      // Still known by where it was, so it can be told from other mail.
      await message.refresh()
      assert.deepEqual([message.imapPath, message.imapUid], ['INBOX', uid])
      await MailSyncService.sync(account)
    }
    assert.deepEqual(pluck(imap.contents('INBOX'), 'subject'), ['Outside message 1'])
  })

  test('mail for a vacation reply is answered at the next look', async ({ assert, cleanup }) => {
    const imap = await startImapServer([])
    const smtp = await startSmtpServer({ username: 'testuser', password: 'testpass' })
    cleanup(() => imap.close())
    cleanup(() => smtp.close())
    const user = await localUser({ account: false })
    const login = { user: 'testuser', password: 'testpass', secure: false, host: '127.0.0.1' }
    const responder = await MailResponder.create({
      userId: user.id,
      address: 'ada@example.com',
      access: { incoming: { ...login, port: imap.port }, outgoing: { ...login, port: smtp.port } },
      body: 'Back on Monday.',
      startsAt: DateTime.now().minus({ days: 1 }),
      endsAt: DateTime.now().plus({ days: 3 }),
    })
    const look = async () => {
      await db.from('mail_responders').update({ checked_at: null })
      return MailResponders.run()
    }
    assert.deepEqual(await look(), [0])
    imap.deliver(rawMessage(1).replace(/^Date: .*$/m, `Date: ${new Date().toUTCString()}`))

    imap.drop(/UID FETCH/, 'reset')
    assert.deepEqual(await look(), [0])
    await responder.refresh()
    assert.match(responder.problem!, /was lost/)

    assert.deepEqual(await look(), [1])
    assert.lengthOf(smtp.received, 1)
    await responder.refresh()
    assert.isNull(responder.problem)
  })
})
