import { test } from '@japa/runner'
import type { Page } from 'playwright'
import User from '#models/user'
import { givePassword, overrideConfig, resetDatabase } from '#tests/helpers'
import { fill, follow, logOut, submit } from './helpers.js'

const savedPages = (page: Page): Promise<string[]> =>
  page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('chatter.page:')))

/** Opens Settings → Security from the account menu, as a person would. */
async function openSettings(page: Page) {
  await page.locator('button[aria-controls="account-menu"]').click()
  await follow(page, '/settings/security')
  await page.waitForURL('**/settings/security')
}

/**
 * Settings opens without a connection, as it looked last time: the app
 * keeps a copy of both pages after it starts. In production the service
 * worker (or the iOS app's bundle) has the pages' code; in development it
 * comes from Vite, so each page is opened once online first.
 */
test.group('Browser: Settings offline', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('opens as last seen, says so, and refreshes when back online', async ({
    visit,
    browserContext,
    assert,
  }) => {
    await givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada' }))
    const page = await visit('/login')
    await fill(page, 'email', 'ada@example.com')
    await submit(page, '/login')
    await page.waitForURL('**/auth/check-email')
    await follow(page, '/login/password')
    await page.waitForURL('**/login/password')
    await fill(page, 'password', 'secret-password')
    await submit(page, '/login/password')
    await page.waitForURL('**/chats')

    // Saved in the background, without opening Settings.
    await page.waitForFunction(
      () =>
        !!localStorage.getItem('chatter.page:/settings/security') &&
        !!localStorage.getItem('chatter.page:/settings/messages'),
      undefined,
      { timeout: 20_000 }
    )

    // Load both pages' code once (see above), then leave Settings.
    await openSettings(page)
    await follow(page, '/settings/messages')
    await page.waitForURL('**/settings/messages')
    await page.goBack()
    await page.goBack()
    await page.waitForURL('**/chats')

    await browserContext.setOffline(true)
    await openSettings(page)
    await page.getByTestId('settings-offline').waitFor()
    await page.getByText('ada@example.com').first().waitFor()

    await follow(page, '/settings/messages')
    await page.waitForURL('**/settings/messages')
    await page.getByTestId('settings-offline').waitFor()

    // A change that needs the server says it can't reach it.
    await page.getByTestId('requests-ask').check()
    await submit(page, '/settings/messages/requests')
    await page.locator('[data-sonner-toast][data-type="error"]').waitFor()

    // Back online, the page loads for real and the note goes.
    await browserContext.setOffline(false)
    await page.getByTestId('settings-offline').waitFor({ state: 'detached' })

    // Signing out leaves no copy of the account's pages behind.
    await logOut(page)
    await page.waitForURL('**/login')
    assert.deepEqual(await savedPages(page), [])
  }).timeout(120_000)
})
