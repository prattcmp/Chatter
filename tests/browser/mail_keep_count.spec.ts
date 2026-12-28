import { test } from '@japa/runner'
import MailAccount from '#models/mail/mail_account'
import { drainBackground } from '#services/mail/background'
import MailSyncService from '#services/mail/mail_sync_service'
import { freshMail, localUser } from '#tests/email_helpers'
import { rawMessage, startImapServer } from '#tests/imap'

/**
 * Settings → Email → Accounts: how much of each mailbox Chatter keeps. The
 * row says how far it has come; the editor takes "All" or any number,
 * typed or from the slider.
 */
test.group('Browser: how many messages to keep', (group) => {
  freshMail(group)

  test('the row shows what’s kept, and any number can be typed', async ({
    visit,
    assert,
    cleanup,
  }) => {
    const imap = await startImapServer(
      Array.from({ length: 30 }, (_, i) => ({ raw: rawMessage(i + 1) }))
    )
    cleanup(() => imap.close())
    const user = await localUser({ account: false })
    const account = await MailAccount.create({
      userId: user.id,
      emailAddress: 'ada@example.com',
      isDefault: true,
      imapHost: '127.0.0.1',
      imapPort: imap.port,
      imapSecure: false,
      imapUsername: 'testuser',
      imapPassword: 'testpass',
      keepCount: 20,
    })
    await MailSyncService.sync(await MailAccount.findOrFail(account.id))
    await drainBackground()

    const page = await visit('/settings/email/accounts')
    const row = page.getByTestId('account-row')
    await row.getByText('20 kept').waitFor()
    await page.getByTestId('mail-storage').waitFor()

    await row.getByRole('button').first().click()
    const number = page.getByTestId('keep-count-number')
    assert.equal(await number.inputValue(), '20')
    await number.fill('269')
    await number.blur()
    await page.getByRole('button', { name: 'Save' }).click()
    await page.getByTestId('account-row').waitFor()

    await account.refresh()
    assert.equal(account.keepCount, 269)

    // All: the number and slider step aside. Its settings open from the gear too.
    await page.getByTestId('account-settings').click()
    await page.getByTestId('keep-all').check()
    assert.isTrue(await page.getByTestId('keep-count-number').isDisabled())
  })
})
