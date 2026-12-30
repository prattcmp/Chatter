import { test } from '@japa/runner'
import type { Page } from 'playwright'
import User from '#models/user'
import { fakeMagicLinks, givePassword, withSignIn } from '#tests/helpers'
import { fakeTexts, texts } from '#tests/sms'
import {
  addPasskeyAuthenticator,
  addRecipient,
  chatPathOf,
  closeBrowsers,
  fill,
  message,
  newBrowser,
  person,
  saveRecoveryKey,
  sendMessage,
  setUpEncryption,
  signIn,
  signInWithLink,
} from './helpers.js'

/**
 * Chat end to end in a real browser: live delivery between two people, names
 * revealed on reply, being several people, and messages that go away.
 */

// Runs in the page (inside evaluate), where it exists; the tests' types have no DOM.
declare function getComputedStyle(element: unknown): { opacity: string }

async function setUpWithPasskey(page: Page) {
  await page.getByTestId('e2ee-start').click()
  await page.getByTestId('e2ee-create-passkey').click()
  return saveRecoveryKey(page)
}

test.group('Browser: chat', (group) => {
  closeBrowsers(group)
  withSignIn(group)

  test('two people chat end to end (one found by phone); names appear only after a reply', async ({
    browser,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    cleanup(fakeTexts())
    await givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada Lovelace' }))
    // Grace has no password: she signs in by link and creates one to protect her keys.
    await User.create({ email: 'grace@example.com', fullName: 'Grace Hopper' })

    const graceContext = await newBrowser(browser)
    const grace = await graceContext.newPage()
    await signInWithLink(grace, links, { email: 'grace@example.com' })
    await setUpEncryption(grace, 'tidal-kettle-orbit')

    // Grace adds her number: a code is texted to it, and she types it back.
    await grace.goto('/settings/security')
    await grace.getByTestId('edit-phone').click()
    await fill(grace, 'phone', '555 0123')
    await grace.locator('[name="phone"]').press('Enter')
    await grace.getByTestId('phone-error').waitFor()
    // Ten digits, punctuated any way, count as a US or Canadian number.
    await fill(grace, 'phone', '(415) 555-0123')
    await grace.locator('[name="phone"]').press('Enter')
    await grace.locator('[name="code"]').waitFor()
    await fill(grace, 'code', texts.code)
    await grace.locator('[name="code"]').press('Enter')
    await grace.waitForURL('**/settings/security')
    const shown = await grace.getByTestId('account-phone').textContent()
    assert.equal(shown?.trim(), '+1 415 555 0123')
    await grace.goto('/chats')

    // Ada signs in, lands on an empty chat, and sets up with a passkey.
    const adaContext = await newBrowser(browser)
    const ada = await adaContext.newPage()
    await addPasskeyAuthenticator(adaContext, ada)
    await signIn(ada)
    await setUpWithPasskey(ada)

    // Ada writes to the number, without its country code (a short one is refused).
    await addRecipient(ada, '415 555 012')
    await ada.getByTestId('recipient-error').waitFor()
    const desktop = ada.viewportSize()!
    await ada.setViewportSize({ width: 390, height: 844 })
    await addRecipient(ada, '(415) 555-0123')

    // On a phone, the text box is now hidden until she taps +.
    const boxWidth = async () => (await ada.locator('[name="recipient"]').boundingBox())!.width
    const plus = ada.getByRole('button', { name: 'Add someone', exact: true })
    await plus.waitFor()
    assert.isAtMost(await boxWidth(), 1)
    await plus.click()
    await plus.waitFor({ state: 'hidden' })
    assert.isAtLeast(await boxWidth(), 160)
    await ada.locator('[name="recipient"]').blur()
    await plus.waitFor()
    await ada.setViewportSize(desktop)
    await plus.waitFor({ state: 'hidden' })
    assert.isAtLeast(await boxWidth(), 160)

    await sendMessage(ada, 'Hello Grace, this is encrypted')
    await ada.waitForURL(/\/chats#/)
    await message(ada, 'Hello Grace, this is encrypted').waitFor()

    // Until Grace replies, Ada only sees the number she typed, and can't
    // tell whether Grace has joined, so the message stays "Pending".
    const typed = await ada.getByTestId('recipient-chip').textContent()
    assert.equal(typed?.trim(), '+1 415 555 0123')
    await message(ada, 'Hello Grace, this is encrypted')
      .getByTestId('message-status')
      .filter({ hasText: 'Pending' })
      .waitFor()
    assert.equal(await ada.getByTestId('send-notice').count(), 0)

    // Grace sees the new chat appear live, opens it and reads the message.
    await grace.getByTestId('chat-link').click()
    await message(grace, 'Hello Grace, this is encrypted').waitFor()
    const chip = await grace.getByTestId('recipient-chip').textContent()
    assert.equal(chip?.trim(), 'Ada Lovelace')

    // Grace replies; Ada receives it live and now sees Grace's name.
    // Grace already knows Ada (she wrote first), so it shows as delivered.
    await sendMessage(grace, 'Hi Ada!')
    await message(grace, 'Hi Ada!')
      .getByTestId('message-status')
      .filter({ hasText: 'Delivered' })
      .waitFor()
    await message(ada, 'Hi Ada!').waitFor()
    await ada.reload()
    await ada.getByTestId('recipient-chip').filter({ hasText: 'Grace Hopper' }).waitFor()

    // Now Ada's messages are delivered too.
    await sendMessage(ada, 'Glad you made it')
    // Only the last message carries the status, and nothing shows under the box.
    await message(ada, 'Glad you made it')
      .getByTestId('message-status')
      .filter({ hasText: 'Delivered' })
      .waitFor()
    assert.equal(await ada.getByTestId('message-status').count(), 1)
    assert.equal(await ada.getByTestId('send-notice').count(), 0)

    // Links in messages open outside the chat, without saying where from.
    await sendMessage(ada, 'Notes at example.com/notes.')
    const link = message(grace, 'Notes at').getByTestId('message-link')
    await link.waitFor()
    assert.equal(await link.textContent(), 'example.com/notes')
    assert.equal(await link.getAttribute('href'), 'https://example.com/notes')
    assert.equal(await link.getAttribute('target'), '_blank')
    assert.include(await link.getAttribute('rel'), 'noreferrer')

    // A message's text can be copied from its options.
    await graceContext.grantPermissions(['clipboard-read', 'clipboard-write'])
    const notes = message(grace, 'Notes at')
    await notes.getByTestId('message-options').click()
    await notes.getByTestId('message-copy').click()
    await grace.getByText('Copied').waitFor()
    assert.equal(
      await grace.evaluate('navigator.clipboard.readText()'),
      'Notes at example.com/notes.'
    )

    // The sidebar can be hidden and shown again.
    await ada.getByTestId('sidebar-hide').click()
    await ada.getByTestId('sidebar-show').click()
    await ada.getByTestId('sidebar').getByTestId('chat-link').waitFor()
  })

  test('with "Ask me first", a new chat shows only its sender until accepted', async ({
    browser,
    assert,
  }) => {
    const { page: grace } = await person(browser, 'Grace Hopper')
    await grace.goto('/settings/messages')
    await grace.getByTestId('requests-ask').check()
    // Exactly "Save": the Username section's button is "Save username".
    await grace.getByRole('button', { name: 'Save', exact: true }).click()
    await grace.getByText('Saved.').waitFor()

    const { page: ada } = await person(browser, 'Ada Lovelace')
    await addRecipient(ada, 'grace@example.com')
    await sendMessage(ada, 'Hello Grace')
    await ada.waitForURL(/\/chats#/)
    // Until Grace replies, Ada only sees the address she typed.
    assert.equal(await ada.getByTestId('recipient-chip').textContent(), 'grace@example.com')

    await grace.goto('/chats')
    await grace.getByTestId('chat-link').filter({ hasText: 'Message request' }).click()
    await grace.getByTestId('request-panel').filter({ hasText: 'Ada Lovelace' }).waitFor()
    assert.equal(await grace.getByText('Hello Grace').count(), 0)
    assert.equal(await grace.locator('[name="message"]').count(), 0)

    await grace.getByTestId('request-accept').click()
    await message(grace, 'Hello Grace').waitFor()
    await sendMessage(grace, 'Hi Ada')
    await message(ada, 'Hi Ada').waitFor()
  })

  test('one person can be two people, and change names', async ({ browser, assert }) => {
    await givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada Lovelace' }))
    await givePassword(await User.create({ email: 'grace@example.com', fullName: 'Grace Hopper' }))
    const adaContext = await newBrowser(browser)
    const graceContext = await newBrowser(browser)
    const ada = await adaContext.newPage()
    const grace = await graceContext.newPage()
    const leaks: string[] = []
    for (const page of [ada, grace]) {
      page.on('request', async (request) => {
        if (!request.url().includes('/m/')) return
        const headers = await request.allHeaders().catch(() => ({}) as Record<string, string>)
        if (headers.cookie || headers.referer) leaks.push(request.url())
      })
    }
    await signIn(grace, 'grace@example.com')
    await setUpEncryption(grace)
    await signIn(ada)
    await setUpEncryption(ada)

    const addGrace = () => addRecipient(ada, 'grace@example.com')
    const rename = async (name: string) => {
      await ada.locator('[name="chatName"]').fill(name)
      await ada.locator('[name="chatName"]').press('Enter')
      await ada.getByTestId('name-panel').waitFor({ state: 'detached' })
    }
    const inGrace = (title: string) => grace.getByTestId('chat-link').filter({ hasText: title })

    // "New chat" in a new chat goes to the "To:" box, also from the phone drawer.
    const newChat = ada.getByTestId('sidebar').getByRole('button', { name: 'New chat' })
    const visits = await ada.evaluate('window.history.length')
    await newChat.click()
    await ada.locator('[name="recipient"]:focus').waitFor()
    const desktop = ada.viewportSize()!
    await ada.setViewportSize({ width: 390, height: 844 })
    await ada.getByTestId('sidebar-show').click()
    await newChat.click()
    await ada.locator('[name="recipient"]:focus').waitFor()
    await ada.setViewportSize(desktop)
    assert.equal(await ada.evaluate('window.history.length'), visits)

    // As herself.
    await addGrace()
    await sendMessage(ada, 'It is Ada')
    await ada.waitForURL(/\/chats#/)
    const first = chatPathOf(ada)
    await inGrace('Ada Lovelace').waitFor()

    // The same person again, under another name: a separate chat.
    await ada.getByTestId('open-name').click()
    await ada.getByTestId('separate-chat').click()
    await rename('Nova')
    await ada.getByTestId('appear-as').filter({ hasText: 'Nova' }).waitFor()
    await sendMessage(ada, 'It is Nova')
    await ada.waitForURL((url) => url.hash !== '' && !first.endsWith(url.hash))
    await inGrace('Nova').click()
    await message(grace, 'It is Nova').waitFor()
    assert.equal(await grace.getByTestId('chat-link').count(), 2)
    const seen = await grace.locator('section:has([name="message"])').textContent()
    assert.notInclude(seen!, 'Ada')

    // A new name comes with the next message, also on the old one, and the
    // chat keeps no record of the change: telling people is up to her.
    await sendMessage(grace, 'Who is this?')
    await message(ada, 'Who is this?').waitFor()
    await ada.getByTestId('open-name').click()
    await rename('Zed')
    await sendMessage(ada, 'Still me')
    await message(grace, 'Still me').waitFor()
    await message(grace, 'It is Nova').getByText('Zed').waitFor()
    const shown = await grace.locator('section:has([name="message"])').textContent()
    assert.notInclude(shown!, 'is now')
    await grace.reload()
    await grace.getByTestId('recipient-chip').filter({ hasText: 'Zed' }).waitFor()
    await inGrace('Ada Lovelace').waitFor()

    // Her other browser uses the same name.
    const laptop = await newBrowser(browser)
    const second = await laptop.newPage()
    await signIn(second)
    await second.getByTestId('chat-link').first().click()
    await message(second, 'Who is this?').waitFor()
    await sendMessage(second, 'From my laptop')
    await message(grace, 'From my laptop').waitFor()
    const chip = await grace.getByTestId('recipient-chip').textContent()
    assert.equal(chip?.trim(), 'Zed')

    assert.deepEqual(leaks, [])
  })

  test('messages disappear, can be deleted, and a send that never ends goes out later', async ({
    browser,
    assert,
  }) => {
    const pages: Page[] = []
    for (const name of ['Ada', 'Grace']) {
      const { page } = await person(browser, name, { clock: true })
      pages.push(page)
    }
    const [ada, grace] = pages
    const remove = async (page: Page, text: string, label: string) => {
      await message(page, text).hover()
      await message(page, text).getByTestId('message-options').click()
      await page.getByRole('button', { name: label }).click()
      await message(page, text).waitFor({ state: 'detached' })
    }

    // The default, for all chats.
    await ada.goto('/settings/messages')
    await ada.locator('[name="defaultRetention"]').selectOption({ label: '7 days' })
    await ada.getByText('Saved.').waitFor()
    await ada.goto('/chats')
    await addRecipient(ada, 'grace@example.com')
    const period = ada.getByTestId('message-retention')
    await period.filter({ hasText: '7d' }).waitFor()
    await sendMessage(ada, 'For a week')
    // Beside its clock, for the sender and the reader: how long it lasts.
    const lasts = (page: Page, text: string, time: string) =>
      message(page, text).getByTestId('message-timer').filter({ hasText: time }).waitFor()
    await lasts(ada, 'For a week', '7 days')
    await grace.getByTestId('chat-link').click()
    await lasts(grace, 'For a week', '7 days')

    // Grace's own messages follow her settings, not Ada's.
    await sendMessage(grace, 'From Grace')
    await message(ada, 'From Grace').waitFor()
    assert.equal(await message(ada, 'From Grace').getByTestId('message-timer').count(), 0)

    // This chat only.
    await ada.getByTestId('open-retention').click()
    await ada.locator('[name="chatRetention"]').selectOption({ label: '24 hours' })
    await period.filter({ hasText: '24h' }).waitFor()
    await ada.getByTestId('retention-panel').getByRole('button', { name: 'Done' }).click()

    // One message only.
    await ada.locator('[name="messageRetention"]').selectOption({ label: '1 minute' })
    await period.filter({ hasText: '1m' }).waitFor()
    await sendMessage(ada, 'For a minute')
    await period.filter({ hasText: '24h' }).waitFor()
    for (const page of pages) {
      await lasts(page, 'For a minute', '1 min')
      // Sent before the chat's setting changed: it keeps its own.
      await lasts(page, 'For a week', '7 days')
    }
    for (const page of pages) {
      await page.clock.fastForward(61_000)
      await message(page, 'For a minute').waitFor({ state: 'detached' })
      await message(page, 'For a week').waitFor()
    }

    // Someone else's message goes only for you, your own for everyone.
    await remove(grace, 'For a week', 'Delete for me')
    await remove(grace, 'From Grace', 'Delete for everyone')
    await message(ada, 'From Grace').waitFor({ state: 'detached' })
    assert.isTrue(await message(ada, 'For a week').isVisible())

    // A send that never ends gives up, and goes out once it can. The
    // connection dies silently mid-send (as after iOS suspends the app).
    // Before, this held every chat operation up for good, even once back.
    // Only the first one hangs (for good: never unrouted); retries go through.
    // (Grace has replied above, so messages go straight to her mailbox.)
    let stall = true
    await ada.route('**/m/mailbox/send', (route) => {
      if (!stall) return route.continue()
      stall = false
      return new Promise(() => undefined)
    })
    const stalled = ada.waitForRequest('**/m/mailbox/send')
    await sendMessage(ada, 'Stuck for a while')
    await stalled
    await ada.clock.fastForward(31_000)
    // The next retry, or catch-up at the latest.
    await ada.clock.fastForward(61_000)
    await message(grace, 'Stuck for a while').waitFor()

    // On a phone everything fits.
    await ada.setViewportSize({ width: 390, height: 844 })
    await ada.getByTestId('chat-actions').click()
    await ada.getByTestId('open-retention').click()
    await ada.getByTestId('retention-panel').waitFor()
    assert.isTrue(await ada.evaluate('document.documentElement.scrollWidth <= innerWidth'))
  })

  test('with the options button hidden, tapping a message opens its options', async ({
    browser,
    assert,
  }) => {
    // Ada is on a phone: a touch screen, so (pointer: coarse).
    const phone = { hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } }
    const { page: ada } = await person(browser, 'Ada', phone)
    const { page: grace } = await person(browser, 'Grace')
    const optionsWidth = async (text: string) => {
      const box = await message(ada, text).getByTestId('message-options').boundingBox()
      return box?.width ?? 0
    }

    await addRecipient(ada, 'grace@example.com')
    await sendMessage(ada, 'Tap me')
    await grace.getByTestId('chat-link').click()
    await message(grace, 'Tap me').waitFor()

    // As before: on a phone the button shows, and tapping the text does nothing.
    await message(ada, 'Tap me').getByTestId('message-options').waitFor()
    assert.isAbove(await optionsWidth('Tap me'), 1)
    await message(ada, 'Tap me').getByText('Tap me').tap()
    assert.equal(await message(ada, 'Tap me').getByTestId('message-copy').count(), 0)

    // Hidden: the button is gone from view, and tapping the message opens
    // its options; tapping again closes them.
    await ada.evaluate(() => localStorage.setItem('app_options', 'hide'))
    await ada.reload()
    await message(ada, 'Tap me').getByTestId('message-options').waitFor({ state: 'attached' })
    assert.isAtMost(await optionsWidth('Tap me'), 1)
    await message(ada, 'Tap me').getByText('Tap me').tap()
    await message(ada, 'Tap me').getByTestId('message-copy').waitFor()
    await message(ada, 'Tap me').getByText('Tap me').tap()
    await message(ada, 'Tap me').getByTestId('message-copy').waitFor({ state: 'detached' })

    // A link inside a message still opens the link, not the options.
    await sendMessage(grace, 'See example.com/notes')
    await message(ada, 'See example.com').waitFor()
    const [popup] = await Promise.all([
      ada.waitForEvent('popup'),
      message(ada, 'See example.com').getByTestId('message-link').tap(),
    ])
    await popup.close()
    assert.equal(await message(ada, 'See example.com').getByTestId('message-copy').count(), 0)

    // On a computer, the button shows when pointing at the message.
    await grace.evaluate(() => localStorage.setItem('app_options', 'hide'))
    await grace.reload()
    const graceOptions = message(grace, 'Tap me').getByTestId('message-options')
    await graceOptions.waitFor({ state: 'attached' })
    assert.equal(await graceOptions.evaluate((element) => getComputedStyle(element).opacity), '0')
    await message(grace, 'Tap me').hover()
    await graceOptions.click()
    await message(grace, 'Tap me').getByTestId('message-copy').waitFor()
  })
})
