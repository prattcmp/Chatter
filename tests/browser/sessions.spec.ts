import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import { givePassword, overrideConfig } from '#tests/helpers'
import { fill, follow, submit, logOut } from './helpers.js'

/**
 * Sessions live on the server, so logging out ends them for real: a copy of
 * the session cookie (malware, a shared computer) stops working too.
 */
test.group('Browser: sessions', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('a copied session cookie stops working after logout', async ({
    visit,
    browser,
    browserContext,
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

    // Someone copies the session cookie into another browser while signed in.
    const copied = await browserContext.cookies()
    const thief = await browser.newContext()
    await thief.addCookies(copied)
    const thiefPage = await thief.newPage()
    await thiefPage.goto(page.url())
    await thiefPage.waitForURL('**/chats')

    // The user logs out; the copy stops working because the session ended server-side.
    await logOut(page)
    await page.waitForURL('**/login')
    await thiefPage.goto(new URL('/chats', page.url()).toString())
    await thiefPage.waitForURL('**/login')
    await thief.close()
  })
})
