import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'
import type { Page } from 'playwright'
import app from '@adonisjs/core/services/app'
import { withSignIn } from '#tests/helpers'
import { addRecipient, closeBrowsers, message, person, sendMessage } from './helpers.js'

/** Images and videos, from picking one to saving it at the other end. */

test.group('Browser: images and videos in chats', (group) => {
  closeBrowsers(group)
  withSignIn(group)

  test('images are sent encrypted, asked about, shown and saved', async ({ browser, assert }) => {
    // Grace wants to be asked about each image.
    const { page: grace } = await person(browser, 'Grace Hopper')
    await grace.goto('/settings/messages')
    await grace.getByTestId('images-ask').check()
    await grace.getByText('Saved.').waitFor()

    const { page: ada } = await person(browser, 'Ada Lovelace')
    // The chat starts with the image itself.
    await addRecipient(ada, 'grace@example.com')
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
    const sent = message(ada, 'A tiny sunset')
    await sent.locator('img').waitFor()

    // Grace sees only that there's an image until she asks for it.
    await grace.goto('/chats')
    await grace.getByTestId('chat-link').click()
    const received = message(grace, 'A tiny sunset')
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
    // Two seconds, tagged with a title and where it was filmed.
    const clip = readFileSync(app.makePath('tests/fixtures/video/clip.mp4'))
    const pickClip = (page: Page) =>
      page
        .getByTestId('image-input')
        .setInputFiles({ name: 'clip.mp4', mimeType: 'video/mp4', buffer: clip })

    const { page: grace } = await person(browser, 'Grace Hopper')
    await grace.goto('/settings/messages')
    await grace.getByTestId('images-ask').check()
    await grace.getByText('Saved.').waitFor()

    const { page: ada } = await person(browser, 'Ada Lovelace')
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
    await addRecipient(ada, 'grace@example.com')
    await pickClip(ada)
    await ada.getByTestId('composer-video').waitFor()
    await sendMessage(ada, 'First light')
    const first = message(ada, 'First light')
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
    await ada.waitForFunction('window.backgroundDone === true')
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
    const cancelled = message(ada, 'Never mind')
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
    const sent = message(ada, 'Waves')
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
    const opening = message(grace, 'First light')
    await opening.getByTestId('video-ask').waitFor()
    const received = message(grace, 'Waves')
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
})
