import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'
import type { BrowserContext, Page } from 'playwright'
import app from '@adonisjs/core/services/app'
import env from '#start/env'
import User from '#models/user'
import SmsService from '#services/sms_service'
import { fakeMagicLinks, givePassword, overrideConfig, resetDatabase } from '#tests/helpers'
import { confirmMagicLink, fill, follow, submit } from './helpers.js'

/**
 * Chat end to end in a real browser: encryption setup (passkey via a
 * virtual authenticator with PRF, or a password, which passwordless
 * accounts create right there), live delivery between two people, names
 * revealed on reply, and unlocking on fresh browsers.
 */

const contexts: BrowserContext[] = []

// Runs in the page (inside evaluate), where it exists; the tests' types have no DOM.
declare function getComputedStyle(element: unknown): { opacity: string }

/** Each person gets their own browser (separate cookies and IndexedDB). */
async function newBrowser(
  browser: { newContext: (options?: object) => Promise<BrowserContext> },
  options: object = {}
) {
  const context = await browser.newContext({ baseURL: env.get('APP_URL'), ...options })
  context.setDefaultTimeout(20_000)
  contexts.push(context)
  return context
}

async function signIn(page: Page, email: string) {
  await page.goto('/login')
  await fill(page, 'email', email)
  await submit(page, '/login')
  await page.waitForURL('**/auth/check-email')
  await follow(page, '/login/password')
  await page.waitForURL('**/login/password')
  await fill(page, 'password', 'secret-password')
  await submit(page, '/login/password')
  await page.waitForURL('**/chats')
}

/** Signs in with an emailed link (no password typed, so none to reuse). */
async function signInWithLink(page: Page, email: string, links: ReturnType<typeof fakeMagicLinks>) {
  await page.goto('/login')
  await fill(page, 'email', email)
  await submit(page, '/login')
  await page.waitForURL('**/auth/check-email')
  await confirmMagicLink(page, links.lastUrl())
  await page.waitForURL('**/chats')
}

/** A platform authenticator (like Touch ID) that supports the PRF extension. */
async function addPasskeyAuthenticator(context: BrowserContext, page: Page, { prf = true } = {}) {
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: prf,
      automaticPresenceSimulation: true,
    },
  })
}

/** Saves the recovery key shown after choosing how to protect the keys. */
async function saveRecoveryKey(page: Page) {
  const recoveryKey = (await page.getByTestId('recovery-key').textContent())!.trim()
  await page.getByTestId('e2ee-recovery-saved').click()
  await page.locator('[name="message"]').waitFor()
  return recoveryKey
}

/** A passwordless account creates its password here (it also signs in). */
async function setUpWithNewPassword(page: Page, password: string) {
  await page.getByTestId('e2ee-start').click()
  await page.getByTestId('e2ee-use-password').click()
  await fill(page, 'e2eeNewPassword', password)
  await fill(page, 'e2eeNewPasswordAgain', password)
  await page.getByTestId('e2ee-choose-password-setup').click()
  return saveRecoveryKey(page)
}

/** Right after a password sign-in: nothing to type, the password is reused. */
async function setUpWithAccountPassword(page: Page) {
  await page.getByTestId('e2ee-start').click()
  await page.getByTestId('e2ee-use-password').click()
  await page.getByTestId('e2ee-choose-password-setup').click()
  return saveRecoveryKey(page)
}

async function setUpWithPasskey(page: Page) {
  await page.getByTestId('e2ee-start').click()
  await page.getByTestId('e2ee-create-passkey').click()
  return saveRecoveryKey(page)
}

/** The open chat's address. A reload is needed to open it with goto(). */
function chatPathOf(page: Page) {
  const url = new URL(page.url())
  return `${url.pathname}${url.hash}`
}

async function sendMessage(page: Page, text: string) {
  await page.locator('[name="message"]').fill(text)
  await page.locator('[name="message"]').press('Enter')
}

test.group('Browser: chat', (group) => {
  // Also after a failure: an open page's live connection keeps the server up.
  group.each.teardown(async () => {
    for (const context of contexts.splice(0)) await context.close()
  })
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('two people chat end to end; names appear only after a reply', async ({
    browser,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada Lovelace' }))
    // Grace has no password: she signs in by link and creates one to protect her keys.
    await User.create({ email: 'grace@example.com', fullName: 'Grace Hopper' })

    const graceContext = await newBrowser(browser)
    const grace = await graceContext.newPage()
    await signInWithLink(grace, 'grace@example.com', links)
    await setUpWithNewPassword(grace, 'tidal-kettle-orbit')

    // Ada signs in, lands on an empty chat, and sets up with a passkey.
    const adaContext = await newBrowser(browser)
    const ada = await adaContext.newPage()
    await addPasskeyAuthenticator(adaContext, ada)
    await signIn(ada, 'ada@example.com')
    await setUpWithPasskey(ada)

    // Ada adds Grace by email and writes to her.
    await ada.locator('[name="recipient"]').fill('grace@example.com')
    await ada.locator('[name="recipient"]').press('Enter')
    await sendMessage(ada, 'Hello Grace, this is encrypted')
    await ada.waitForURL(/\/chats#/)
    await ada.getByTestId('message').filter({ hasText: 'Hello Grace, this is encrypted' }).waitFor()

    // Until Grace replies, Ada only sees the address she typed, and can't
    // tell whether Grace has joined, so the message stays "Pending".
    assert.equal(await ada.getByTestId('recipient-chip').textContent(), 'grace@example.com')
    await ada
      .getByTestId('message')
      .filter({ hasText: 'Hello Grace, this is encrypted' })
      .getByTestId('message-status')
      .filter({ hasText: 'Pending' })
      .waitFor()
    assert.equal(await ada.getByTestId('send-notice').count(), 0)

    // Grace sees the new chat appear live, opens it and reads the message.
    await grace.getByTestId('chat-link').click()
    await grace
      .getByTestId('message')
      .filter({ hasText: 'Hello Grace, this is encrypted' })
      .waitFor()
    const chip = await grace.getByTestId('recipient-chip').textContent()
    assert.equal(chip?.trim(), 'Ada Lovelace')

    // Grace replies; Ada receives it live and now sees Grace's name.
    // Grace already knows Ada (she wrote first), so it shows as delivered.
    await sendMessage(grace, 'Hi Ada!')
    await grace
      .getByTestId('message')
      .filter({ hasText: 'Hi Ada!' })
      .getByTestId('message-status')
      .filter({ hasText: 'Delivered' })
      .waitFor()
    await ada.getByTestId('message').filter({ hasText: 'Hi Ada!' }).waitFor()
    await ada.reload()
    await ada.getByTestId('recipient-chip').filter({ hasText: 'Grace Hopper' }).waitFor()

    // Now Ada's messages are delivered too.
    await sendMessage(ada, 'Glad you made it')
    // Only the last message carries the status, and nothing shows under the box.
    await ada
      .getByTestId('message')
      .filter({ hasText: 'Glad you made it' })
      .getByTestId('message-status')
      .filter({ hasText: 'Delivered' })
      .waitFor()
    assert.equal(await ada.getByTestId('message-status').count(), 1)
    assert.equal(await ada.getByTestId('send-notice').count(), 0)

    // Links in messages open outside the chat, without saying where from.
    await sendMessage(ada, 'Notes at example.com/notes.')
    const link = grace
      .getByTestId('message')
      .filter({ hasText: 'Notes at' })
      .getByTestId('message-link')
    await link.waitFor()
    assert.equal(await link.textContent(), 'example.com/notes')
    assert.equal(await link.getAttribute('href'), 'https://example.com/notes')
    assert.equal(await link.getAttribute('target'), '_blank')
    assert.include(await link.getAttribute('rel'), 'noreferrer')

    // A message's text can be copied from its options.
    await graceContext.grantPermissions(['clipboard-read', 'clipboard-write'])
    const notes = grace.getByTestId('message').filter({ hasText: 'Notes at' })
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

    await adaContext.close()
    await graceContext.close()
  })

  test('with "Ask me first", a new chat shows only its sender until accepted', async ({
    browser,
    assert,
  }) => {
    await givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada Lovelace' }))
    await givePassword(await User.create({ email: 'grace@example.com', fullName: 'Grace Hopper' }))

    const graceContext = await newBrowser(browser)
    const grace = await graceContext.newPage()
    await signIn(grace, 'grace@example.com')
    await setUpWithAccountPassword(grace)
    await grace.goto('/settings/messages')
    await grace.getByTestId('requests-ask').check()
    await grace.getByRole('button', { name: 'Save' }).click()
    await grace.getByText('Saved.').waitFor()

    const adaContext = await newBrowser(browser)
    const ada = await adaContext.newPage()
    await signIn(ada, 'ada@example.com')
    await setUpWithAccountPassword(ada)
    await ada.locator('[name="recipient"]').fill('grace@example.com')
    await ada.locator('[name="recipient"]').press('Enter')
    await sendMessage(ada, 'Hello Grace')
    await ada.waitForURL(/\/chats#/)

    await grace.goto('/chats')
    await grace.getByTestId('chat-link').filter({ hasText: 'Message request' }).click()
    await grace.getByTestId('request-panel').filter({ hasText: 'Ada Lovelace' }).waitFor()
    assert.equal(await grace.getByText('Hello Grace').count(), 0)
    assert.equal(await grace.locator('[name="message"]').count(), 0)

    await grace.getByTestId('request-accept').click()
    await grace.getByTestId('message').filter({ hasText: 'Hello Grace' }).waitFor()
    await sendMessage(grace, 'Hi Ada')
    await ada.getByTestId('message').filter({ hasText: 'Hi Ada' }).waitFor()
  })

  test('images are sent encrypted, asked about, shown and saved', async ({ browser, assert }) => {
    await givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada Lovelace' }))
    await givePassword(await User.create({ email: 'grace@example.com', fullName: 'Grace Hopper' }))

    // Grace wants to be asked about each image.
    const graceContext = await newBrowser(browser)
    const grace = await graceContext.newPage()
    await signIn(grace, 'grace@example.com')
    await setUpWithAccountPassword(grace)
    await grace.goto('/settings/messages')
    await grace.getByTestId('images-ask').check()
    await grace.getByText('Saved.').waitFor()

    const adaContext = await newBrowser(browser)
    const ada = await adaContext.newPage()
    await signIn(ada, 'ada@example.com')
    await setUpWithAccountPassword(ada)
    // The chat starts with the image itself.
    await ada.locator('[name="recipient"]').fill('grace@example.com')
    await ada.locator('[name="recipient"]').press('Enter')
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    )
    await ada
      .getByTestId('image-input')
      .setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: png })
    await ada.getByTestId('composer-image').waitFor()
    await sendMessage(ada, 'A tiny sunset')
    await ada.waitForURL(/\/chats#/)
    const sent = ada.getByTestId('message').filter({ hasText: 'A tiny sunset' })
    await sent.locator('img').waitFor()

    // Grace sees only that there's an image until she asks for it.
    await grace.goto('/chats')
    await grace.getByTestId('chat-link').click()
    const received = grace.getByTestId('message').filter({ hasText: 'A tiny sunset' })
    await received.getByTestId('image-ask').waitFor()
    assert.equal(await received.locator('img').count(), 0)
    await received.getByTestId('image-show').click()
    await received.locator('img').waitFor()

    // Opened full screen, it can be saved (a download outside the iPhone app).
    await received.getByRole('button', { name: 'Open image' }).click()
    await grace.getByTestId('image-viewer').waitFor()
    const [download] = await Promise.all([
      grace.waitForEvent('download'),
      grace.getByTestId('image-save').click(),
    ])
    assert.match(download.suggestedFilename(), /^Chatter .+\.jpeg$/)
    await grace.keyboard.press('Escape')

    // Kept in her vault: still there after a reload, without asking again.
    await grace.reload()
    await grace.getByTestId('chat-link').click()
    await received.locator('img').waitFor()
  })

  test('videos are re-encoded with their progress shown, then asked about and played', async ({
    browser,
    assert,
  }) => {
    await givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada Lovelace' }))
    await givePassword(await User.create({ email: 'grace@example.com', fullName: 'Grace Hopper' }))
    // Two seconds, tagged with a title and where it was filmed.
    const clip = readFileSync(app.makePath('tests/fixtures/video/clip.mp4'))
    const pickClip = (page: Page) =>
      page
        .getByTestId('image-input')
        .setInputFiles({ name: 'clip.mp4', mimeType: 'video/mp4', buffer: clip })

    const graceContext = await newBrowser(browser)
    const grace = await graceContext.newPage()
    await signIn(grace, 'grace@example.com')
    await setUpWithAccountPassword(grace)
    await grace.goto('/settings/messages')
    await grace.getByTestId('images-ask').check()
    await grace.getByText('Saved.').waitFor()

    const adaContext = await newBrowser(browser)
    const ada = await adaContext.newPage()
    await signIn(ada, 'ada@example.com')
    await setUpWithAccountPassword(ada)
    // Every status the bubble shows, however briefly. (As a string: these
    // tests are type-checked without the DOM's types.)
    await ada.evaluate(`{
      const seen = (window.videoStatuses = [])
      new MutationObserver(() => {
        for (const el of document.querySelectorAll('[data-testid="video-status"]')) {
          const text = el.textContent.trim()
          if (text && seen.at(-1) !== text) seen.push(text)
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true })
    }`)
    const statuses = () => ada.evaluate<string[]>('window.videoStatuses')
    const requests: string[] = []
    ada.on('request', (request) => {
      const operation = request.url().split('/m/')[1]
      if (operation?.startsWith('blob/') || operation === 'door/invite') requests.push(operation)
    })

    // The chat starts with a video: prepared in the draft, then the chat
    // opens and the parts go up. The parts are held here for a moment.
    let releaseParts = () => {}
    const partsHeld = new Promise<void>((resolve) => (releaseParts = resolve))
    await ada.route('**/m/blob/part', async (route) => {
      await partsHeld
      await route.continue()
    })
    await ada.locator('[name="recipient"]').fill('grace@example.com')
    await ada.locator('[name="recipient"]').press('Enter')
    await pickClip(ada)
    await ada.getByTestId('composer-video').waitFor()
    await sendMessage(ada, 'First light')
    const first = ada.getByTestId('message').filter({ hasText: 'First light' })
    await first.getByTestId('video-status').waitFor()
    await ada.waitForURL(/\/chats#/)
    // Its row says so in the chat list, and nobody has been invited yet.
    await ada.getByTestId('chat-video-status').filter({ hasText: 'Sending video' }).waitFor()
    assert.notInclude(requests, 'door/invite')

    // Leaving the iOS app: the background time waits for the video.
    // (`void`: evaluate would otherwise wait for the promise.)
    await ada.evaluate(
      'window.backgroundDone = false; void window.chatterSendPending().then(() => (window.backgroundDone = true))'
    )
    await ada.waitForTimeout(1000)
    assert.isFalse(await ada.evaluate<boolean>('window.backgroundDone'))
    releaseParts()
    await first.getByTestId('video-play').waitFor()
    await ada.waitForFunction('window.backgroundDone === true', undefined, { timeout: 10_000 })
    await ada.unrouteAll({ behavior: 'wait' })
    // Sent: the row is back to normal, and the invitation went with it.
    await ada.getByTestId('chat-video-status').waitFor({ state: 'detached' })
    assert.include(requests, 'door/invite')

    // Cancelled while it's being started: nothing more goes up.
    const partsBefore = requests.filter((r) => r === 'blob/part').length
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await ada.route('**/m/blob/put', async (route) => {
      await held
      await route.continue()
    })
    await pickClip(ada)
    await ada.getByTestId('composer-video').waitFor()
    await sendMessage(ada, 'Never mind')
    const cancelled = ada.getByTestId('message').filter({ hasText: 'Never mind' })
    await cancelled.getByTestId('video-status').filter({ hasText: 'Encrypting' }).waitFor()
    await cancelled.getByTestId('video-cancel').click()
    await cancelled.waitFor({ state: 'detached' })
    release()
    await ada.unrouteAll({ behavior: 'wait' })
    await ada.waitForTimeout(500)
    assert.equal(requests.filter((r) => r === 'blob/part').length, partsBefore)

    // The parts can't go up at first: it says so, and a retry carries on.
    let failing = true
    await ada.route('**/m/blob/part', (route) => (failing ? route.abort() : route.continue()))
    await pickClip(ada)
    await sendMessage(ada, 'Waves')
    const sent = ada.getByTestId('message').filter({ hasText: 'Waves' })
    await sent.getByTestId('video-status').filter({ hasText: 'Tap to retry' }).waitFor()
    const { length: before } = await statuses()
    const puts = requests.filter((r) => r === 'blob/put').length
    failing = false
    await sent.getByTestId('video-retry').click()
    await sent.getByTestId('video-play').waitFor()
    const all = await statuses()
    assert.isTrue(all.some((s) => /^Preparing video… \d+%$/.test(s)))
    assert.isTrue(all.some((s) => /^Sending… \d of 2$/.test(s)))
    // Not re-encoded, nor started again, on retry.
    assert.isFalse(all.slice(before).some((s) => s.startsWith('Preparing')))
    assert.equal(requests.filter((r) => r === 'blob/put').length, puts)

    // What was sent is a fresh MP4, without the original's tags.
    await sent.getByTestId('video-play').click()
    await ada.getByTestId('video-player').waitFor()
    const [download] = await Promise.all([
      ada.waitForEvent('download'),
      ada.getByTestId('video-save').click(),
    ])
    assert.match(download.suggestedFilename(), /^Chatter .+\.mp4$/)
    const path = await download.path()
    const saved = readFileSync(path!)
    assert.equal(saved.subarray(4, 8).toString(), 'ftyp')
    assert.notInclude(saved.toString('latin1'), '37.7749')
    assert.notInclude(saved.toString('latin1'), 'Secret place')
    await ada.keyboard.press('Escape')

    // Grace is asked first, then downloads and plays it.
    await grace.goto('/chats')
    await grace.getByTestId('chat-link').click()
    // The chat came with its first video, invited with it.
    const opening = grace.getByTestId('message').filter({ hasText: 'First light' })
    await opening.getByTestId('video-ask').waitFor()
    const received = grace.getByTestId('message').filter({ hasText: 'Waves' })
    await received.getByTestId('video-ask').waitFor()
    await received.getByTestId('video-download').click()
    await received.getByTestId('video-play').click()
    const player = grace.getByTestId('video-player')
    await player.waitFor()
    await grace.waitForFunction(
      `document.querySelector('[data-testid="video-player"]')?.videoWidth > 0`
    )
    const width = await player.evaluate(
      (video) => (video as unknown as { videoWidth: number }).videoWidth
    )
    assert.equal(width, 480)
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
    await setUpWithAccountPassword(grace)
    await signIn(ada, 'ada@example.com')
    await setUpWithAccountPassword(ada)

    const addGrace = async () => {
      await ada.locator('[name="recipient"]').fill('grace@example.com')
      await ada.locator('[name="recipient"]').press('Enter')
    }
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
    await grace.getByTestId('message').filter({ hasText: 'It is Nova' }).waitFor()
    assert.equal(await grace.getByTestId('chat-link').count(), 2)
    const seen = await grace.locator('section:has([name="message"])').textContent()
    assert.notInclude(seen!, 'Ada')

    // A new name comes with the next message, also on the old one, and the
    // chat keeps no record of the change: telling people is up to her.
    await sendMessage(grace, 'Who is this?')
    await ada.getByTestId('message').filter({ hasText: 'Who is this?' }).waitFor()
    await ada.getByTestId('open-name').click()
    await rename('Zed')
    await sendMessage(ada, 'Still me')
    await grace.getByTestId('message').filter({ hasText: 'Still me' }).waitFor()
    await grace.getByTestId('message').filter({ hasText: 'It is Nova' }).getByText('Zed').waitFor()
    const shown = await grace.locator('section:has([name="message"])').textContent()
    assert.notInclude(shown!, 'is now')
    await grace.reload()
    await grace.getByTestId('recipient-chip').filter({ hasText: 'Zed' }).waitFor()
    await inGrace('Ada Lovelace').waitFor()

    // Her other browser uses the same name.
    const laptop = await newBrowser(browser)
    const second = await laptop.newPage()
    await signIn(second, 'ada@example.com')
    await second.getByTestId('chat-link').first().click()
    await second.getByTestId('message').filter({ hasText: 'Who is this?' }).waitFor()
    await sendMessage(second, 'From my laptop')
    await grace.getByTestId('message').filter({ hasText: 'From my laptop' }).waitFor()
    const chip = await grace.getByTestId('recipient-chip').textContent()
    assert.equal(chip?.trim(), 'Zed')

    assert.deepEqual(leaks, [])
    for (const context of [laptop, adaContext, graceContext]) await context.close()
  })

  test('messages disappear, and can be deleted', async ({ browser, assert }) => {
    const pages: Page[] = []
    for (const name of ['Ada', 'Grace']) {
      const email = `${name.toLowerCase()}@example.com`
      await givePassword(await User.create({ email, fullName: name }), 'secret-password')
      const context = await newBrowser(browser)
      const page = await context.newPage()
      await page.clock.install()
      await signIn(page, email)
      await setUpWithAccountPassword(page)
      pages.push(page)
    }
    const [ada, grace] = pages
    const message = (page: Page, text: string) =>
      page.getByTestId('message').filter({ hasText: text })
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
    await ada.locator('[name="recipient"]').fill('grace@example.com')
    await ada.locator('[name="recipient"]').press('Enter')
    const period = ada.getByTestId('message-retention')
    await period.filter({ hasText: '7d' }).waitFor()
    await sendMessage(ada, 'For a week')
    await message(ada, 'For a week').getByTestId('message-timer').waitFor()
    await grace.getByTestId('chat-link').click()
    await message(grace, 'For a week').getByTestId('message-timer').waitFor()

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
    await message(grace, 'For a minute').waitFor()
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

    // On a phone everything fits.
    await ada.setViewportSize({ width: 390, height: 844 })
    await ada.getByTestId('chat-actions').click()
    await ada.getByTestId('open-retention').click()
    await ada.getByTestId('retention-panel').waitFor()
    assert.isTrue(await ada.evaluate('document.documentElement.scrollWidth <= innerWidth'))
  }).timeout(120_000)

  test('with the options button hidden, tapping a message opens its options', async ({
    browser,
    assert,
  }) => {
    const pages: Page[] = []
    for (const name of ['Ada', 'Grace']) {
      const email = `${name.toLowerCase()}@example.com`
      await givePassword(await User.create({ email, fullName: name }), 'secret-password')
      // Ada is on a phone: a touch screen, so (pointer: coarse).
      const context = await newBrowser(
        browser,
        name === 'Ada'
          ? { hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } }
          : {}
      )
      const page = await context.newPage()
      await signIn(page, email)
      await setUpWithAccountPassword(page)
      pages.push(page)
    }
    const [ada, grace] = pages
    const message = (page: Page, text: string) =>
      page.getByTestId('message').filter({ hasText: text })
    const optionsWidth = async (text: string) => {
      const box = await message(ada, text).getByTestId('message-options').boundingBox()
      return box?.width ?? 0
    }

    await ada.locator('[name="recipient"]').fill('grace@example.com')
    await ada.locator('[name="recipient"]').press('Enter')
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
  }).timeout(120_000)

  test('new browsers unlock with the password (no second prompt) or the recovery key', async ({
    browser,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada Lovelace' }))
    await givePassword(await User.create({ email: 'grace@example.com', fullName: 'Grace Hopper' }))

    const graceContext = await newBrowser(browser)
    const grace = await graceContext.newPage()
    await signIn(grace, 'grace@example.com')
    await setUpWithAccountPassword(grace)

    const adaContext = await newBrowser(browser)
    const ada = await adaContext.newPage()
    await signIn(ada, 'ada@example.com')
    const recoveryKey = await setUpWithAccountPassword(ada)

    await ada.locator('[name="recipient"]').fill('grace@example.com')
    await ada.locator('[name="recipient"]').press('Enter')
    await sendMessage(ada, 'Remember this')
    await ada.waitForURL(/\/chats#/)
    await ada.getByTestId('message').filter({ hasText: 'Remember this' }).waitFor()
    const chatPath = chatPathOf(ada)

    // A fresh browser: signing in with the password unlocks the keys too.
    const laptop = await newBrowser(browser)
    const second = await laptop.newPage()
    await signIn(second, 'ada@example.com')
    await second.locator('[name="message"]').waitFor()
    await second.goto(`/chats?fresh${chatPath.slice('/chats'.length)}`)
    await second.getByTestId('message').filter({ hasText: 'Remember this' }).waitFor()

    // Signed in by link instead: the gate asks for the account password.
    const tablet = await newBrowser(browser)
    const third = await tablet.newPage()
    await signInWithLink(third, 'ada@example.com', links)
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
    await third.getByTestId('message').filter({ hasText: 'Remember this' }).waitFor()

    // And the recovery key always works.
    const phone = await newBrowser(browser)
    const fourth = await phone.newPage()
    await signInWithLink(fourth, 'ada@example.com', links)
    await fourth.getByTestId('e2ee-choose-recovery').click()
    await fill(fourth, 'e2eeRecoveryKey', recoveryKey)
    await fourth.locator('form:has([name="e2eeRecoveryKey"]) [type="submit"]').click()
    await fourth.getByTestId('e2ee-skip-passkey').click()
    await fourth.goto(`/chats?fresh${chatPath.slice('/chats'.length)}`)
    await fourth.getByTestId('message').filter({ hasText: 'Remember this' }).waitFor()
    assert.isTrue(
      await fourth.getByTestId('message').filter({ hasText: 'Remember this' }).isVisible()
    )

    for (const context of [phone, tablet, laptop, adaContext, graceContext]) await context.close()
  })

  test('add a phone number in settings, and get messages sent to it', async ({
    browser,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    const sms = SmsService.fake()
    cleanup(sms.restore)
    await givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada Lovelace' }))
    await User.create({ email: 'grace@example.com', fullName: 'Grace Hopper' })

    // Grace adds her number: a code is texted to it, and she types it back.
    const graceContext = await newBrowser(browser)
    const grace = await graceContext.newPage()
    await signInWithLink(grace, 'grace@example.com', links)
    await setUpWithNewPassword(grace, 'tidal-kettle-orbit')
    await grace.goto('/settings/security')
    await grace.getByTestId('edit-phone').click()
    await fill(grace, 'phone', '555 0123')
    await grace.locator('[name="phone"]').press('Enter')
    await grace.getByTestId('phone-error').waitFor()
    // Ten digits, punctuated any way, count as a US or Canadian number.
    await fill(grace, 'phone', '(415) 555-0123')
    await grace.locator('[name="phone"]').press('Enter')
    await grace.locator('[name="code"]').waitFor()
    const code = /\b(\d{6})\b/.exec(sms.sent.at(-1)!.body)![1]
    await fill(grace, 'code', code)
    await grace.locator('[name="code"]').press('Enter')
    await grace.waitForURL('**/settings/security')
    const shown = await grace.getByTestId('account-phone').textContent()
    assert.equal(shown?.trim(), '+1 415 555 0123')
    await grace.goto('/chats')

    // Ada writes to the number, without its country code (a short one is refused).
    const adaContext = await newBrowser(browser)
    const ada = await adaContext.newPage()
    await signIn(ada, 'ada@example.com')
    await setUpWithAccountPassword(ada)
    await ada.locator('[name="recipient"]').fill('415 555 012')
    await ada.locator('[name="recipient"]').press('Enter')
    await ada.getByTestId('recipient-error').waitFor()
    const desktop = ada.viewportSize()!
    await ada.setViewportSize({ width: 390, height: 844 })
    await ada.locator('[name="recipient"]').fill('(415) 555-0123')
    await ada.locator('[name="recipient"]').press('Enter')
    const chip = await ada.getByTestId('recipient-chip').textContent()
    assert.equal(chip?.trim(), '+1 415 555 0123')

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

    await sendMessage(ada, 'Hello by phone')
    await ada.waitForURL(/\/chats#/)

    await grace.getByTestId('chat-link').click()
    await grace.getByTestId('message').filter({ hasText: 'Hello by phone' }).waitFor()
    for (const context of [adaContext, graceContext]) await context.close()
  })

  test('when the server is down, the page stays and says so', async ({ browser, assert }) => {
    await givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada Lovelace' }))
    const context = await newBrowser(browser)
    const ada = await context.newPage()
    await signIn(ada, 'ada@example.com')
    await setUpWithAccountPassword(ada)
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
    await ada.locator('[name="message"]').waitFor()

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
    await ada.locator('[name="message"]').waitFor()
  })

  test('a send that never ends gives up, and goes out once it can', async ({ browser }) => {
    const pages: Page[] = []
    const browsers: BrowserContext[] = []
    for (const name of ['Ada', 'Grace']) {
      const email = `${name.toLowerCase()}@example.com`
      await givePassword(await User.create({ email, fullName: name }), 'secret-password')
      const context = await newBrowser(browser)
      const page = await context.newPage()
      await page.clock.install()
      await signIn(page, email)
      await setUpWithAccountPassword(page)
      pages.push(page)
      browsers.push(context)
    }
    const [ada, grace] = pages
    const message = (page: Page, text: string) =>
      page.getByTestId('message').filter({ hasText: text })

    await ada.locator('[name="recipient"]').fill('grace@example.com')
    await ada.locator('[name="recipient"]').press('Enter')
    await sendMessage(ada, 'Hello')
    await grace.getByTestId('chat-link').click()
    await message(grace, 'Hello').waitFor()
    // Once she replies, messages go straight to her mailbox.
    await sendMessage(grace, 'Hi Ada')
    await message(ada, 'Hi Ada').waitFor()

    // The connection dies silently mid-send (as after iOS suspends the app).
    // Before, this held every chat operation up for good, even once back.
    // Only the first one hangs (for good: never unrouted); retries go through.
    let stall = true
    await browsers[0].route('**/m/mailbox/send', (route) => {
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
  })

  test('settings show the email and make a new recovery key that replaces the old one', async ({
    browser,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada Lovelace' }))

    const adaContext = await newBrowser(browser)
    const ada = await adaContext.newPage()
    await signIn(ada, 'ada@example.com')
    const oldKey = await setUpWithAccountPassword(ada)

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

    // On a new browser the old key no longer unlocks; the new one does.
    const phone = await newBrowser(browser)
    const second = await phone.newPage()
    await signInWithLink(second, 'ada@example.com', links)
    await second.getByTestId('e2ee-choose-recovery').click()
    await fill(second, 'e2eeRecoveryKey', oldKey)
    await second.locator('form:has([name="e2eeRecoveryKey"]) [type="submit"]').click()
    await second.getByRole('alert').waitFor()
    await fill(second, 'e2eeRecoveryKey', newKey)
    await second.locator('form:has([name="e2eeRecoveryKey"]) [type="submit"]').click()
    await second.getByTestId('e2ee-skip-passkey').click()
    await second.locator('[name="message"]').waitFor()

    for (const context of [phone, adaContext]) await context.close()
  })

  test('a passkey without PRF (like Bitwarden) explains why and offers a password', async ({
    browser,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await User.create({ email: 'ada@example.com', fullName: 'Ada Lovelace' })

    const context = await newBrowser(browser)
    const page = await context.newPage()
    await addPasskeyAuthenticator(context, page, { prf: false })
    await signInWithLink(page, 'ada@example.com', links)

    await page.getByTestId('e2ee-start').click()
    await page.getByTestId('e2ee-create-passkey').click()
    await page.getByTestId('recovery-key').waitFor()
    // The passkey is only created after the recovery key is saved.
    const recoveryKey = (await page.getByTestId('recovery-key').textContent())!.trim()
    await page.getByTestId('e2ee-recovery-saved').click()

    const alert = page.getByRole('alert')
    await alert.waitFor()
    const message = (await alert.textContent())!
    assert.include(message, "This passkey can't unlock encryption keys")
    assert.notInclude(message.toLowerCase(), 'passphrase')

    // Back on the choice, with the password form open; the same recovery key stays.
    await fill(page, 'e2eeNewPassword', 'ada-password')
    await fill(page, 'e2eeNewPasswordAgain', 'ada-password')
    await page.getByTestId('e2ee-choose-password-setup').click()
    await page.locator('[name="message"]').waitFor()
    assert.isNotEmpty(recoveryKey)

    await context.close()
  })
})
