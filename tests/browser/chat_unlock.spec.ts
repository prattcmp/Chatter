import { test } from '@japa/runner'
import User from '#models/user'
import { fakeMagicLinks, withSignIn } from '#tests/helpers'
import {
  addPasskeyAuthenticator,
  addRecipient,
  chatPathOf,
  closeBrowsers,
  fill,
  follow,
  message,
  newBrowser,
  person,
  sendMessage,
  signIn,
  signInWithLink,
  unlocked,
} from './helpers.js'

/**
 * Unlocking on fresh browsers, by password or recovery key, and what the page
 * says when the keys can't be had. Passkeys come from a virtual authenticator.
 */

test.group('Browser: unlocking chats', (group) => {
  closeBrowsers(group)
  withSignIn(group)

  test('new browsers unlock by password or recovery key, and Settings replaces the key', async ({
    browser,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await person(browser, 'Grace Hopper')
    const { page: ada, recoveryKey: oldKey } = await person(browser, 'Ada Lovelace')

    await addRecipient(ada, 'grace@example.com')
    await sendMessage(ada, 'Remember this')
    await ada.waitForURL(/\/chats#/)
    await message(ada, 'Remember this').waitFor()
    const chatPath = chatPathOf(ada)

    // A fresh browser: signing in with the password unlocks the keys too.
    const laptop = await newBrowser(browser)
    const second = await laptop.newPage()
    await signIn(second)
    await unlocked(second)
    await second.goto(`/chats?fresh${chatPath.slice('/chats'.length)}`)
    await message(second, 'Remember this').waitFor()

    // Signed in by link instead: the gate asks for the account password.
    const tablet = await newBrowser(browser)
    const third = await tablet.newPage()
    await signInWithLink(third, links)
    // Waiting for the person, so the sidebar mustn't say it's loading.
    await third.getByTestId('sidebar').getByText('Your chats are locked.').waitFor()
    await third.getByTestId('e2ee-choose-password').click()
    await fill(third, 'e2eeUnlockPassword', 'wrong password')
    await third.locator('[name="e2eeUnlockPassword"]').press('Enter')
    await third.getByRole('alert').waitFor()
    await fill(third, 'e2eeUnlockPassword', 'secret-password')
    await third.locator('[name="e2eeUnlockPassword"]').press('Enter')
    await third.getByTestId('e2ee-skip-passkey').click()
    await third.goto(`/chats?fresh${chatPath.slice('/chats'.length)}`)
    await message(third, 'Remember this').waitFor()

    // Settings show the email, and make a new recovery key.
    await ada.goto('/settings/security')
    const shownEmail = await ada.getByTestId('account-email').textContent()
    assert.equal(shownEmail?.trim(), 'ada@example.com')
    // A full load, so the password from sign-in isn't in memory: it asks.
    await ada.goto('/settings/security/recovery-key')
    await fill(ada, 'password', 'wrong password')
    await ada.locator('[name="password"]').press('Enter')
    await ada.getByRole('alert').waitFor()
    await fill(ada, 'password', 'secret-password')
    await ada.locator('[name="password"]').press('Enter')
    const newKey = (await ada.getByTestId('new-recovery-key').textContent())!.trim()
    assert.notEqual(newKey, oldKey)
    await ada.getByTestId('recovery-key-saved').click()
    await ada.getByTestId('recovery-key-replaced').waitFor()

    // On a new browser the old recovery key no longer unlocks; the new one does.
    const phone = await newBrowser(browser)
    const fourth = await phone.newPage()
    await signInWithLink(fourth, links)
    await fourth.getByTestId('e2ee-choose-recovery').click()
    await fill(fourth, 'e2eeRecoveryKey', oldKey)
    await fourth.locator('form:has([name="e2eeRecoveryKey"]) [type="submit"]').click()
    await fourth.getByRole('alert').waitFor()
    await fill(fourth, 'e2eeRecoveryKey', newKey)
    await fourth.locator('form:has([name="e2eeRecoveryKey"]) [type="submit"]').click()
    await fourth.getByTestId('e2ee-skip-passkey').click()
    await fourth.goto(`/chats?fresh${chatPath.slice('/chats'.length)}`)
    await message(fourth, 'Remember this').waitFor()
    assert.isTrue(await message(fourth, 'Remember this').isVisible())
  })

  test('a passkey without PRF offers a password; with the server down, the page says so', async ({
    browser,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await User.create({ email: 'ada@example.com', fullName: 'Ada Lovelace' })

    // A passkey without PRF (like Bitwarden) explains why and offers a password.
    const context = await newBrowser(browser)
    const ada = await context.newPage()
    await addPasskeyAuthenticator(context, ada, { prf: false })
    await signInWithLink(ada, links)

    await ada.getByTestId('e2ee-start').click()
    await ada.getByTestId('e2ee-create-passkey').click()
    await ada.getByTestId('recovery-key').waitFor()
    // The passkey is only created after the recovery key is saved.
    const recoveryKey = (await ada.getByTestId('recovery-key').textContent())!.trim()
    await ada.getByTestId('e2ee-recovery-saved').click()

    const alert = ada.getByRole('alert')
    await alert.waitFor()
    const explained = (await alert.textContent())!
    assert.include(explained, "This passkey can't unlock encryption keys")
    assert.notInclude(explained.toLowerCase(), 'passphrase')

    // Back on the choice, with the password form open; the same recovery key stays.
    await fill(ada, 'e2eeNewPassword', 'ada-password')
    await fill(ada, 'e2eeNewPasswordAgain', 'ada-password')
    await ada.getByTestId('e2ee-choose-password-setup').click()
    await unlocked(ada)
    assert.isNotEmpty(recoveryKey)

    const proxyError = { status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }

    // Moving to another page: still on this one, with a toast and no error dialog.
    await context.route('**/settings/**', (route) => route.fulfill(proxyError))
    await ada.locator('button[aria-controls="account-menu"]').click()
    await follow(ada, '/settings/security')
    await ada.locator('[data-sonner-toast]').waitFor()
    assert.equal(new URL(ada.url()).pathname, '/chats')
    assert.equal(await ada.locator('dialog[open]').count(), 0)
    await context.unroute('**/settings/**')

    // Loading the keys: an explanation and a way to try again.
    await context.route(/^[^/]+:\/\/[^/]+\/e2ee\//, (route) => route.fulfill(proxyError))
    await ada.reload()
    const error = await ada.getByTestId('e2ee-load-error').textContent()
    await ada.getByTestId('sidebar').getByText("Couldn't load your chats.").waitFor()
    assert.notInclude(error!, 'JSON')
    await context.unrouteAll()
    await ada.getByTestId('e2ee-retry').click()
    await unlocked(ada)

    // Loading that never ends (as after iOS suspends the app): after a while
    // it says so, and trying again works.
    await ada.clock.install()
    await context.route('**/e2ee/identity', () => new Promise(() => undefined))
    const stalled = ada.waitForRequest('**/e2ee/identity')
    await ada.reload()
    await stalled
    await ada.clock.fastForward(16_000)
    const stuck = await ada.getByTestId('e2ee-load-error').textContent()
    assert.include(stuck!, 'taking too long')
    await context.unrouteAll({ behavior: 'ignoreErrors' })
    await ada.getByTestId('e2ee-retry').click()
    await unlocked(ada)
  })
})
