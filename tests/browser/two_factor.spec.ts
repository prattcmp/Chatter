import { test } from '@japa/runner'
import jsQRModule from 'jsqr'
import { PNG } from 'pngjs'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import { givePassword, overrideConfig, recentlyConfirmed, totpCode } from '#tests/helpers'
import { fill, follow, submit } from './helpers.js'

// jsqr is CommonJS: at runtime the default import is the decode function, but
// TypeScript types it as the module object, so give it its real signature.
const jsQR = jsQRModule as unknown as (
  data: Uint8ClampedArray,
  width: number,
  height: number
) => { data: string } | null

/**
 * Turning on 2FA the way a person does: the QR code on the page is
 * screenshotted and decoded (like an authenticator app scanning it), and the
 * secret inside it is used to generate the codes.
 */
test.group('Browser: two-factor authentication', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('scan the QR code, turn 2FA on, then sign in with a code', async ({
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

    const page = await visit('/settings/security/two-factor')

    // The QR code is SVG generated on the server; screenshot it with its white margin.
    const qr = page.locator('svg[shape-rendering="crispEdges"]').locator('..')
    const png = PNG.sync.read(await qr.screenshot())
    const decoded = jsQR(new Uint8ClampedArray(png.data), png.width, png.height)
    assert.exists(decoded, 'the QR code should be readable')

    // What an authenticator app would store from the scan.
    const otpauth = new URL(decoded!.data)
    assert.equal(otpauth.protocol, 'otpauth:')
    const secret = otpauth.searchParams.get('secret')!

    await fill(page, 'code', totpCode(secret))
    await submit(page, '/settings/security/two-factor')
    await page.waitForLoadState('networkidle')
    await user.refresh()
    assert.isTrue(user.hasTwoFactor)

    // Sign out and back in: the code step appears and accepts the next code.
    await browserContext.clearCookies()
    const signIn = await visit('/login')
    await fill(signIn, 'email', 'ada@example.com')
    await submit(signIn, '/login')
    await signIn.waitForURL('**/auth/check-email')
    await follow(signIn, '/login/password')
    await signIn.waitForURL('**/login/password')
    await fill(signIn, 'password', 'secret-password')
    await submit(signIn, '/login/password')
    await signIn.waitForURL('**/login/verify')

    await fill(signIn, 'code', totpCode(secret, 1))
    await submit(signIn, '/login/verify')
    await signIn.waitForURL('**/chats')
  })
})
