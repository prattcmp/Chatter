import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import SmsService from '#services/sms_service'
import {
  enableTwoFactor,
  fakeMagicLinks,
  givePassword,
  overrideConfig,
  totpCode,
} from '#tests/helpers'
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
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('signs up with a magic link, confirms the name, skips setup, logs out', async ({
    visit,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    const page = await visit('/')
    await page.waitForURL('**/login')
    await fill(page, 'email', 'ada@example.com')
    await submit(page, '/login')
    await page.waitForURL('**/auth/check-email')

    // Open the emailed link and press Continue: a new account asks for the name.
    await confirmMagicLink(page, links.lastUrl())
    await page.waitForURL('**/start')
    await fill(page, 'fullName', 'Ada Lovelace')
    await submit(page, '/start')
    await page.waitForURL('**/account/setup')

    // Skipping setup is just going on to chat.
    await page.goto('/chats')
    await page.assertPath('/chats')
    const user = await User.findByOrFail('email', 'ada@example.com')
    assert.equal(user.fullName, 'Ada Lovelace')
    assert.isNotNull(user.emailVerifiedAt)
    assert.isFalse(user.hasPassword)

    await logOut(page)
    await page.waitForURL('**/login')
  })

  test('an abandoned signup asks for the name again on the next sign-in', async ({
    visit,
    browserContext,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    let page = await visit('/login')
    await fill(page, 'email', 'ada@example.com')
    await submit(page, '/login')
    await page.waitForURL('**/auth/check-email')
    await confirmMagicLink(page, links.lastUrl())
    await page.waitForURL('**/start')

    // Leave without saving a name, then come back from a "new browser".
    await browserContext.clearCookies()
    page = await visit('/login')
    await fill(page, 'email', 'ada@example.com')
    await submit(page, '/login')
    await page.waitForURL('**/auth/check-email')
    await confirmMagicLink(page, links.lastUrl())
    await page.waitForURL('**/start')
  })

  test('creates a password when turning on encryption, then signs in with it', async ({
    visit,
    cleanup,
    assert,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    const page = await visit('/login')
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

    // Setup sent a public key and sign-in a signature; never the password.
    assert.isTrue(
      sent.some((line) => line.includes('/login/password') && line.includes('signature'))
    )
    assert.isFalse(sent.some((line) => line.includes('secret-password')))
  })

  test('opening / and signing in with a magic link leads to chats', async ({ visit, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    const page = await visit('/')
    await page.waitForURL('**/login')
    await fill(page, 'email', 'ada@example.com')
    await submit(page, '/login')
    await page.waitForURL('**/auth/check-email')
    await confirmMagicLink(page, links.lastUrl())
    await page.waitForURL('**/chats')
  })

  test('a wrong password stays on the password step', async ({ visit }) => {
    await givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada' }))

    const page = await visit('/login')
    await fill(page, 'email', 'ada@example.com')
    await submit(page, '/login')
    // Every email lands on "check your inbox", which offers the password instead.
    await page.waitForURL('**/auth/check-email')
    await follow(page, '/login/password')
    await page.waitForURL('**/login/password')

    await fill(page, 'password', 'wrong-password')
    await submit(page, '/login/password')
    await page.waitForLoadState('networkidle')
    await page.assertPath('/login/password')
  })

  test('"email me a link instead" signs in without a password', async ({ visit, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada' }))

    const page = await visit('/login')
    await fill(page, 'email', 'ada@example.com')
    await submit(page, '/login')
    // Every email lands on "check your inbox", which offers the password instead.
    await page.waitForURL('**/auth/check-email')
    await follow(page, '/login/password')
    await page.waitForURL('**/login/password')

    await submit(page, '/login/link')
    await page.waitForURL('**/auth/check-email')

    // A returning user goes straight to the app, without the name step.
    await confirmMagicLink(page, links.lastUrl())
    await page.waitForURL('**/chats')
  })

  test('with 2FA on, signing in asks for the authenticator code', async ({ visit, assert }) => {
    const user = await givePassword(
      await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    )
    const { secret } = await enableTwoFactor(user)

    const page = await visit('/login')
    await fill(page, 'email', 'ada@example.com')
    await submit(page, '/login')
    // Every email lands on "check your inbox", which offers the password instead.
    await page.waitForURL('**/auth/check-email')
    await follow(page, '/login/password')
    await page.waitForURL('**/login/password')
    await fill(page, 'password', 'secret-password')
    await submit(page, '/login/password')

    await page.waitForURL('**/login/verify')
    // Not signed in until the code is entered.
    const beforeCode = await page.request.get('/chats', { maxRedirects: 0 })
    assert.isFalse(beforeCode.ok())

    // The code from enabling 2FA was used up, so use the next 30-second window.
    await fill(page, 'code', totpCode(secret, 1))
    await submit(page, '/login/verify')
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

  test('offers only configured social providers', async ({ visit, assert, cleanup }) => {
    cleanup(overrideConfig('chatter.auth.providers', ['google', 'microsoft']))

    const page = await visit('/login')
    const link = (provider: string) => page.locator(`a[href="/auth/${provider}/redirect"]`)
    const offered = (provider: string) => link(provider).count()

    // Wait for the page to render before counting.
    await link('google').waitFor()

    assert.equal(await offered('google'), 1)
    assert.equal(await offered('microsoft'), 1)
    assert.equal(await offered('facebook'), 0)
  })
})
