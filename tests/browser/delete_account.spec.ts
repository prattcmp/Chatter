import { test } from '@japa/runner'
import User from '#models/user'
import { recentlyConfirmed, withSignIn } from '#tests/helpers'

/**
 * Settings → Security → Delete account, for an account that never turned on
 * encryption (no chats to leave). The chat part is covered by
 * tests/functional/delete_account.spec.ts with real chat clients.
 */
test.group('Browser: deleting an account', (group) => {
  withSignIn(group)

  test('asks to confirm first, then deletes the account and signs out', async ({
    visit,
    browserContext,
    assert,
  }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await browserContext.loginAs(user)

    const page = await visit('/settings/security')
    await page.getByRole('link', { name: 'Delete account…' }).click()
    await page.waitForURL('**/settings/account/delete')

    // Not confirmed lately: off to "confirm it's you", and nothing is deleted.
    await page.getByTestId('delete-understood').check()
    await page.getByTestId('delete-account').click()
    await page.waitForURL('**/settings/security/confirm')
    assert.isNotNull(await User.find(user.id))

    await browserContext.setSession(recentlyConfirmed())
    const again = await visit('/settings/account/delete')
    await again.getByTestId('delete-understood').check()
    await again.getByTestId('delete-account').click()
    await again.waitForURL((url) => !url.pathname.startsWith('/settings'))
    assert.isNull(await User.find(user.id))
  }).timeout(60_000)

  test('an answer that never comes back still counts when the account is gone', async ({
    visit,
    browserContext,
    assert,
  }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await browserContext.loginAs(user)
    await browserContext.setSession(recentlyConfirmed())

    const page = await visit('/settings/account/delete')
    // The server deletes the account, but its answer is lost on the way back.
    await page.route('**/settings/account', async (route) => {
      if (route.request().method() !== 'DELETE' || route.request().postData()) {
        return route.continue()
      }
      await route.fetch()
      await route.abort('failed')
    })
    await page.getByTestId('delete-understood').check()
    await page.getByTestId('delete-account').click()
    await page.waitForURL((url) => !url.pathname.startsWith('/settings'))
    assert.isNull(await User.find(user.id))
  }).timeout(60_000)
})
