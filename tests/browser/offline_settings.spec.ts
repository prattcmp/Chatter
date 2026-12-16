import { test } from '@japa/runner'
import type { Page } from 'playwright'
import jsQRModule from 'jsqr'
import { PNG } from 'pngjs'
import User from '#models/user'
import {
  givePassword,
  overrideConfig,
  recentlyConfirmed,
  totpCode,
  resetDatabase,
} from '#tests/helpers'
import { fill, follow, logOut, submit } from './helpers.js'

// jsqr is CommonJS: at runtime the default import is the decode function, but
// TypeScript types it as the module object, so give it its real signature.
const jsQR = jsQRModule as unknown as (
  data: Uint8ClampedArray,
  width: number,
  height: number
) => { data: string } | null

const savedPages = (page: Page): Promise<string[]> =>
  page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('chatter.page:')))

/** Opens Settings → Security from the account menu, as a person would. */
async function openSettings(page: Page) {
  await page.locator('button[aria-controls="account-menu"]').click()
  await follow(page, '/settings/security')
  await page.waitForURL('**/settings/security')
}

/**
 * Turning on 2FA the way a person does: the QR code on the page is
 * screenshotted and decoded (like an authenticator app scanning it), and the
 * secret inside it is used to generate the codes.
 *
 * Then Settings opens without a connection, as it looked last time: the app
 * keeps a copy of both pages after it starts. In production the service
 * worker (or the iOS app's bundle) has the pages' code; in development it
 * comes from Vite, so each page is opened once online first.
 */
test.group('Browser: two-factor authentication and Settings offline', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('turn 2FA on from the QR code, sign in with a code; Settings then works offline', async ({
    visit,
    browserContext,
    assert,
  }) => {
    const user = await givePassword(
      await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    )
    await browserContext.loginAs(user)
    // Security changes need a recent sign-in or confirmation.
    await browserContext.setSession(recentlyConfirmed())

    const setup = await visit('/settings/security/two-factor')

    // The QR code is SVG generated on the server; screenshot it with its white margin.
    const qr = setup.locator('svg[shape-rendering="crispEdges"]').locator('..')
    const png = PNG.sync.read(await qr.screenshot())
    const decoded = jsQR(new Uint8ClampedArray(png.data), png.width, png.height)
    assert.exists(decoded, 'the QR code should be readable')

    // What an authenticator app would store from the scan.
    const otpauth = new URL(decoded!.data)
    assert.equal(otpauth.protocol, 'otpauth:')
    const secret = otpauth.searchParams.get('secret')!

    await fill(setup, 'code', totpCode(secret))
    await submit(setup, '/settings/security/two-factor')
    await setup.waitForLoadState('networkidle')
    await user.refresh()
    assert.isTrue(user.hasTwoFactor)

    // Sign out and back in: the code step appears and accepts the next code.
    // (Nothing this first page saved is kept, so the offline copy below is
    // the one made after signing in.)
    await setup.evaluate(() => localStorage.clear())
    await setup.close()
    await browserContext.clearCookies()
    const page = await visit('/login')
    await fill(page, 'email', 'ada@example.com')
    await submit(page, '/login')
    await page.waitForURL('**/auth/check-email')
    await follow(page, '/login/password')
    await page.waitForURL('**/login/password')
    await fill(page, 'password', 'secret-password')
    await submit(page, '/login/password')
    await page.waitForURL('**/login/verify')
    await fill(page, 'code', totpCode(secret, 1))
    await submit(page, '/login/verify')
    await page.waitForURL('**/chats')

    // Settings pages are saved in the background, without opening Settings.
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
