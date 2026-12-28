import { test } from '@japa/runner'
import { overrideConfig } from '#tests/helpers'
import { freshMail, localUser } from '#tests/email_helpers'

/**
 * Settings → Email → Accounts: one list, and adding a mailbox starts with
 * a choice of provider, each with its own mark. On the website there's no
 * "Store encrypted on the Chatter server" box: only the desktop app can keep a
 * mailbox on the computer.
 */
test.group('Browser: adding a mail account', (group) => {
  freshMail(group)

  test('offers Gmail, Microsoft, Yahoo, Proton and IMAP, each with an icon', async ({
    visit,
    assert,
    cleanup,
  }) => {
    cleanup(overrideConfig('email.oauth.google', { clientId: 'client-id', clientSecret: 'secret' }))
    cleanup(
      overrideConfig('email.oauth.microsoft', { clientId: 'client-id', clientSecret: 'secret' })
    )
    cleanup(overrideConfig('email.protonMail', { bridge: '/nowhere/bridge', folder: '/nowhere' }))
    await localUser({ account: false })

    const page = await visit('/settings/email/accounts')
    await page.getByTestId('add-account').click()
    await page.getByTestId('connect-account').waitFor()

    for (const option of ['google', 'microsoft', 'yahoo', 'proton', 'manual']) {
      const button = page.getByTestId(`connect-${option}`)
      assert.isTrue(await button.isEnabled(), `${option} can be chosen`)
      assert.equal(await button.locator('svg').count(), 1, `${option} has its icon`)
    }
    assert.equal(await page.getByTestId('sync-with-server').count(), 0)

    // Without an app Yahoo has approved, Yahoo takes an app password here.
    await page.getByTestId('connect-yahoo').click()
    await page.getByTestId('yahoo-sign-in').waitFor()
    await page.getByRole('button', { name: 'Back' }).click()

    // Proton signs in here, through the server's Bridge, and says so first.
    await page.getByTestId('connect-proton').click()
    const notice = page.getByTestId('proton-notice')
    await notice.waitFor()
    assert.include(await notice.innerText(), 'Always on only')
    assert.include(await notice.innerText(), 'can read this mail')
    await page.getByLabel('Proton address or user name').fill('ada')
    await page.getByLabel('Proton password').fill('a password')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await page.getByTestId('proton-error').waitFor()
    assert.include(await page.getByTestId('proton-error').innerText(), 'isn’t running')
    assert.equal(await page.getByLabel('Proton password').inputValue(), '')
  })

  test('Gmail takes an app password when Google’s sign-in isn’t there or didn’t work', async ({
    visit,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })

    // No Google app on this server: the Gmail choice goes straight to the form.
    const page = await visit('/settings/email/accounts')
    await page.getByTestId('add-account').click()
    const gmail = page.getByTestId('connect-google')
    assert.include(await gmail.innerText(), 'app password you make at Google')
    await gmail.click()
    await page.getByTestId('gmail-sign-in').waitFor()
    await page.getByRole('button', { name: 'Back' }).click()
    assert.equal(await page.getByTestId('gmail-app-password').count(), 0)

    // With one, it's offered beside Google's sign-in.
    cleanup(overrideConfig('email.oauth.google', { clientId: 'client-id', clientSecret: 'secret' }))
    const again = await visit('/settings/email/accounts')
    await again.getByTestId('add-account').click()
    assert.include(await again.getByTestId('connect-google').innerText(), 'Sign in with Google')
    await again.getByTestId('gmail-app-password').click()
    await again.getByTestId('gmail-sign-in').waitFor()

    // Back from Google's sign-in failing: the form, at once.
    const back = await visit('/settings/email/accounts?gmail=app-password')
    await back.getByTestId('gmail-sign-in').waitFor()
    assert.notInclude(back.url(), 'gmail=')
  })
})
