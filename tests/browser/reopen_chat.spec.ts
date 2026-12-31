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

/** The sealed record of the chat open last (Keystore), which is new every time it's saved. */
const lastChatRecord = (page: Page) =>
  page.evaluate(async () => {
    const answer = (request: any) =>
      new Promise<any>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    const db = await answer((globalThis as any).indexedDB.open('chatter-e2ee'))
    try {
      const store = db.transaction('kv').objectStore('kv')
      const names = await answer(store.getAllKeys())
      const name = names.find((key: unknown) => String(key).endsWith('/lastChat'))
      const record = name && (await answer(store.get(name)))
      return record ? String(record.iv) : null
    } finally {
      db.close()
    }
  })

/**
 * Opens a chat with `open`, and waits until it's saved as the one to reopen.
 * That takes milliseconds, but a reload before then drops it.
 */
async function openAndKeep(page: Page, open: () => Promise<unknown>) {
  const before = await lastChatRecord(page)
  await open()
  for (const end = Date.now() + 10_000; (await lastChatRecord(page)) === before;) {
    if (Date.now() > end) throw new Error("The chat that was opened wasn't saved as the last one.")
    await page.waitForTimeout(20)
  }
}

/** Starts a chat, which is then the one to reopen. */
const writeTo = (page: Page, address: string, text: string) =>
  openAndKeep(page, async () => {
    await addRecipient(page, address)
    await sendMessage(page, text)
    await page.waitForURL(/\/chats#/)
    await message(page, text).waitFor()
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
    const { page, context } = await person(browser, 'Ada Lovelace')

    await writeTo(page, 'grace@example.com', 'Hello Grace')
    const grace = chatPathOf(page)

    await page.getByRole('button', { name: 'New chat' }).click()
    await page.waitForURL((url) => !url.hash)
    await writeTo(page, 'alan@example.com', 'Hello Alan')
    const alan = chatPathOf(page)
    assert.notEqual(alan, grace)

    for (const start of ['/chats', '/']) {
      await page.goto(start)
      await message(page, 'Hello Alan').waitFor()
      assert.equal(chatPathOf(page), alan)
    }

    // Back to the older one: that's the one to reopen now, even if you leave
    // while the app is still waiting for the server.
    const held = Promise.withResolvers<void>()
    await context.route('**/m/**', async (route) => {
      await held.promise
      await route.fallback().catch(() => undefined)
    })
    const waiting = page.waitForRequest('**/m/**')
    await page.evaluate(() => (globalThis as any).dispatchEvent(new Event('online')))
    await waiting
    await openAndKeep(page, async () => {
      await page
        .locator(`[data-testid="chat-link"][href="${grace.slice('/chats'.length)}"]`)
        .click()
      await message(page, 'Hello Grace').waitFor()
    })
    await context.unroute('**/m/**')
    held.resolve()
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

  test('asking for a new chat while the chats load keeps the new chat', async ({
    browser,
    assert,
  }) => {
    await User.create({ email: 'grace@example.com', fullName: 'Grace Hopper' })
    const { page, context } = await person(browser, 'Ada Lovelace')
    await writeTo(page, 'grace@example.com', 'Hello Grace')

    const held = Promise.withResolvers<void>()
    await context.route('**/m/vault/read', async (route) => {
      await held.promise
      await route.fallback()
    })
    const loading = page.waitForRequest('**/m/vault/read')
    await page.goto('/chats')
    await loading
    await page.getByRole('button', { name: 'New chat' }).click()
    held.resolve()
    await unlocked(page)
    await page.getByTestId('chat-link').waitFor()
    assert.equal(chatPathOf(page), '/chats')
  })

  test('going to another tab while the chats load keeps the last chat for coming back', async ({
    browser,
    assert,
  }) => {
    await User.create({ email: 'grace@example.com', fullName: 'Grace Hopper' })
    const { page, context } = await person(browser, 'Ada Lovelace')
    await writeTo(page, 'grace@example.com', 'Hello Grace')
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
