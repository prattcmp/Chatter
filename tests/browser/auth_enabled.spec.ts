import { test } from '@japa/runner'
import User from '#models/user'
import SmsService from '#services/sms_service'
import { fakeMagicLinks, overrideConfig, withSignIn } from '#tests/helpers'
import { confirmMagicLink, fill, follow, submit, logOut } from './helpers.js'

/**
 * AUTH_ENABLED=true, clicked through in a real browser. The test server
 * runs in this process, so the faked mailer captures the magic links.
 * Assertions are about URLs and data, not UI text.
 *
 * Flow: /login (email) → magic link → first sign-in only: /start (name)
 * → /account/setup (optional 2FA) → app. A first password is created when
 * turning on encryption.
 */
test.group('Browser: auth enabled', (group) => {
  withSignIn(group)

  test('signs up by link, creates a password with encryption, signs in with it or a link', async ({
    visit,
    browser,
    browserContext,
    cleanup,
    assert,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    // Signed out, / is the homepage, and Get started goes to sign-in.
    const page = await visit('/')
    await page.getByTestId('home-start').click()
    await page.waitForURL('**/login')
    // Everything the browser sends, to check the password itself never leaves it.
    const sent: string[] = []
    page.on('request', (request) => sent.push(`${request.url()} ${request.postData() ?? ''}`))

    await fill(page, 'email', 'ada@example.com')
    await submit(page, '/login')
    await page.waitForURL('**/auth/check-email')
    await confirmMagicLink(page, links.lastUrl())
    await page.waitForURL('**/start')
    await fill(page, 'fullName', 'Ada Lovelace')
    await submit(page, '/start')
    await page.waitForURL('**/account/setup')
    // Setup offers 2FA, never a password.
    assert.equal(await page.locator('input[type="password"]').count(), 0)
    const user = await User.findByOrFail('email', 'ada@example.com')
    assert.equal(user.fullName, 'Ada Lovelace')
    assert.isNotNull(user.emailVerifiedAt)
    assert.isFalse(user.hasPassword)

    // The one place a first password is created: turning on encryption.
    await page.goto('/chats')
    await page.getByTestId('e2ee-start').click()
    await page.getByTestId('e2ee-use-password').click()
    await fill(page, 'e2eeNewPassword', 'secret-password')
    await fill(page, 'e2eeNewPasswordAgain', 'secret-password')
    await page.getByTestId('e2ee-choose-password-setup').click()
    await page.getByTestId('e2ee-recovery-saved').click()
    await page.locator('[name="message"]').waitFor()

    await logOut(page)
    await page.waitForURL('**/login')

    // A returning user signs in with it, and the keys unlock with no second prompt.
    await fill(page, 'email', 'ada@example.com')
    await submit(page, '/login')
    // Every email lands on "check your inbox", which offers the password instead.
    await page.waitForURL('**/auth/check-email')
    await follow(page, '/login/password')
    await page.waitForURL('**/login/password')
    await fill(page, 'password', 'secret-password')
    await submit(page, '/login/password')
    await page.waitForURL('**/chats')
    await page.locator('[name="message"]').waitFor()
    // Signed in, / opens the chats rather than the homepage.
    await page.goto('/')
    await page.waitForURL('**/chats')

    // Setup sent a public key and sign-in a signature; never the password.
    assert.isTrue(
      sent.some((line) => line.includes('/login/password') && line.includes('signature'))
    )
    assert.isFalse(sent.some((line) => line.includes('secret-password')))

    // Sessions live on the server, so logging out ends them for real: a copy
    // of the session cookie (malware, a shared computer) stops working too.
    const thief = await browser.newContext()
    await thief.addCookies(await browserContext.cookies())
    const thiefPage = await thief.newPage()
    await thiefPage.goto(page.url())
    await thiefPage.waitForURL('**/chats')
    await logOut(page)
    await page.waitForURL('**/login')
    await thiefPage.goto(new URL('/chats', page.url()).toString())
    await thiefPage.waitForURL('**/login')
    await thief.close()

    // "Email me a link instead" from the password step signs in without it,
    // straight to the app (a returning user skips the name step).
    await fill(page, 'email', 'ada@example.com')
    await submit(page, '/login')
    await page.waitForURL('**/auth/check-email')
    await follow(page, '/login/password')
    await page.waitForURL('**/login/password')
    await submit(page, '/login/link')
    await page.waitForURL('**/auth/check-email')
    await confirmMagicLink(page, links.lastUrl())
    await page.waitForURL('**/chats')
  })

  test('when a text fails, the email form takes over and says why', async ({ visit, cleanup }) => {
    cleanup(SmsService.fake().restore)
    cleanup(overrideConfig('chatter.sms.ceilings', { code: 0, login: 0, signin: 0 }))

    const page = await visit('/login?method=phone')
    for (const phone of ['+14155550100', '+14155550101']) {
      await fill(page, 'phone', phone)
      await submit(page, '/login/phone')
      await page.locator('[name="email"]').waitFor({ timeout: 5000 })
      await page.locator('[data-sonner-toast][data-type="error"]').waitFor({ timeout: 5000 })
      // Again from here, where the URL already says email.
      await page.getByRole('button', { name: 'Use your phone number instead' }).click()
    }

    // A mistake in the number keeps the phone form, with the error.
    await fill(page, 'phone', '123')
    await submit(page, '/login/phone')
    await page.locator('[name="phone"][aria-invalid="true"]').waitFor({ timeout: 5000 })
  })
})
