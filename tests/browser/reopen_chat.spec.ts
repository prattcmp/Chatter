import { test } from '@japa/runner'
import type { Page } from 'playwright'
import User from '#models/user'
import { withSignIn } from '#tests/helpers'
import {
  addRecipient,
  chatPathOf,
  closeBrowsers,
  message,
  person,
  sendMessage,
  unlocked,
} from './helpers.js'

/**
 * A fresh start of the app, which always begins without a chat in the address
 * (`/` on the website, /chats in the iOS and desktop apps).
 */

/**
 * Waits for what the page has queued under its chats' lock, such as the chat
 * open last (composables/use_chat.ts). Web Locks are first come, first served:
 * asked for now, the lock comes once all of that is written.
 */
const afterQueuedWrites = (page: Page) =>
  page.evaluate(async () => {
    const { held = [], pending = [] } = await navigator.locks.query()
    const names = new Set(
      [...held, ...pending]
        .map((lock) => lock.name)
        .filter((name) => name?.startsWith('chatter-e2ee-'))
    )
    for (const name of names) await navigator.locks.request(name!, async () => {})
  })

test.group('Browser: reopening the last chat', (group) => {
  closeBrowsers(group)
  withSignIn(group)

  test('a fresh start opens the chat you were in, not the newest one', async ({
    browser,
    assert,
  }) => {
    await User.create({ email: 'grace@example.com', fullName: 'Grace Hopper' })
    await User.create({ email: 'alan@example.com', fullName: 'Alan Turing' })
    const { page } = await person(browser, 'Ada Lovelace')

    await addRecipient(page, 'grace@example.com')
    await sendMessage(page, 'Hello Grace')
    await page.waitForURL(/\/chats#/)
    await message(page, 'Hello Grace').waitFor()
    const grace = chatPathOf(page)

    await page.getByRole('button', { name: 'New chat' }).click()
    await page.waitForURL((url) => !url.hash)
    await addRecipient(page, 'alan@example.com')
    await sendMessage(page, 'Hello Alan')
    await page.waitForURL(/\/chats#/)
    await message(page, 'Hello Alan').waitFor()
    const alan = chatPathOf(page)
    assert.notEqual(alan, grace)

    for (const start of ['/chats', '/']) {
      await page.goto(start)
      await message(page, 'Hello Alan').waitFor()
      assert.equal(chatPathOf(page), alan)
    }

    // Back to the older one: that's the one to reopen now.
    await page.locator(`[data-testid="chat-link"][href="${grace.slice('/chats'.length)}"]`).click()
    await message(page, 'Hello Grace').waitFor()
    await afterQueuedWrites(page)
    await page.goto('/chats')
    await message(page, 'Hello Grace').waitFor()
    assert.equal(chatPathOf(page), grace)

    // Reopening adds no step of its own to go back through.
    await page.getByRole('button', { name: 'New chat' }).click()
    await page.waitForURL((url) => !url.hash)
    await unlocked(page)

    // The chat's id is only stored sealed.
    const id = grace.split('#')[1]
    const inTheClear = await page.evaluate(
      (chat) => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes(chat),
      id
    )
    assert.isFalse(inTheClear)
  })

  test('going to another tab while the chats load keeps the last chat for coming back', async ({
    browser,
    assert,
  }) => {
    await User.create({ email: 'grace@example.com', fullName: 'Grace Hopper' })
    const { page, context } = await person(browser, 'Ada Lovelace')
    await addRecipient(page, 'grace@example.com')
    await sendMessage(page, 'Hello Grace')
    await page.waitForURL(/\/chats#/)
    await message(page, 'Hello Grace').waitFor()
    const chat = chatPathOf(page)

    // The chats take a while to load, and meanwhile you look at the calendar.
    const held = Promise.withResolvers<void>()
    await context.route('**/vault/read', async (route) => {
      await held.promise
      await route.fallback()
    })
    const loading = page.waitForRequest('**/vault/read')
    await page.goto('/chats')
    await loading
    await page.getByTestId('tab-calendar').first().click()
    await page.waitForURL('**/calendar**')
    held.resolve()
    await page.locator(`[data-testid="tab-messages"][href="${chat}"]`).first().waitFor()
    assert.match(new URL(page.url()).pathname, /^\/calendar/)

    await page.getByTestId('tab-messages').first().click()
    await message(page, 'Hello Grace').waitFor()
    assert.equal(chatPathOf(page), chat)
  })
})
