import { test } from '@japa/runner'
import type { BrowserContext, Page } from 'playwright'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import User from '#models/user'
import PushService from '#services/push_service'
import { settle } from '#tests/e2ee_helpers'
import { givePassword, overrideConfig, resetDatabase } from '#tests/helpers'
import { fill, follow, submit } from './helpers.js'

const PHONE = 'ab'.repeat(32)
const contexts: BrowserContext[] = []

/** Makes the page believe it's in the iOS app, with notifications allowed. */
function pretendToBeTheApp(token: string) {
  const listeners: Record<string, (event: object) => void> = {}
  const method = (name: string, rtype = 'promise') => ({ name, rtype })
  Object.assign(globalThis, {
    webkit: { messageHandlers: { bridge: { postMessage() {} } } },
    Capacitor: {
      PluginHeaders: [
        {
          name: 'PushNotifications',
          methods: [
            method('checkPermissions'),
            method('register'),
            method('addListener', 'callback'),
            method('removeListener', 'callback'),
            method('getDeliveredNotifications'),
            method('removeDeliveredNotifications'),
            method('removeAllDeliveredNotifications'),
          ],
        },
        // The server's cookies live in the Keychain in the bundled app, and
        // so do the notification extension's preview keys.
        {
          name: 'SecureStore',
          methods: [
            method('readSession'),
            method('saveSession'),
            method('removeSession'),
            method('savePreviews'),
            method('removePreviews'),
          ],
        },
        // Offered like in the app; these tests choose a password instead.
        { name: 'Passkey', methods: [method('create')] },
      ],
      async nativePromise(plugin: string, name: string, options: { jar?: string; chats?: string }) {
        if (plugin === 'SecureStore') {
          if (name === 'saveSession') sessionStorage.setItem('fake-session', options.jar ?? '')
          if (name === 'removeSession') sessionStorage.removeItem('fake-session')
          if (name === 'savePreviews') sessionStorage.setItem('fake-previews', options.chats!)
          if (name === 'removePreviews') sessionStorage.removeItem('fake-previews')
          return { jar: sessionStorage.getItem('fake-session') }
        }
        if (name === 'getDeliveredNotifications') return { notifications: [] }
        if (name === 'register') setTimeout(() => listeners.registration({ value: token }))
        return { receive: 'granted' }
      },
      async nativeCallback(
        _plugin: string,
        name: string,
        options: { eventName: string },
        callback: (event: object) => void
      ) {
        if (name === 'addListener') listeners[options.eventName] = callback
        return options.eventName
      },
    },
  })
}

async function person(browser: any, email: string, fullName: string, app = false) {
  await givePassword(await User.create({ email, fullName }))
  const context: BrowserContext = await browser.newContext({
    baseURL: env.get('APP_URL'),
    ...(app && { viewport: { width: 393, height: 852 } }),
  })
  contexts.push(context)
  context.setDefaultTimeout(20_000)
  if (app) await context.addInitScript(pretendToBeTheApp, PHONE)
  const page = await context.newPage()
  await page.goto('/login')
  await fill(page, 'email', email)
  await submit(page, '/login')
  await page.waitForURL('**/auth/check-email')
  await follow(page, '/login/password')
  await page.waitForURL('**/login/password')
  await fill(page, 'password', 'secret-password')
  await submit(page, '/login/password')
  await page.waitForURL('**/chats')
  await page.getByTestId('e2ee-start').click()
  await page.getByTestId('e2ee-use-password').click()
  await page.getByTestId('e2ee-choose-password-setup').click()
  await page.getByTestId('e2ee-recovery-saved').click()
  await page.locator('[name="message"]').waitFor()
  return page
}

/** Waits until this phone is (or isn't) linked to a mailbox. */
async function linked(expected: boolean) {
  for (let i = 0; i < 200; i++) {
    const rows = await db.from('mailbox_pushes')
    if (rows.length > 0 === expected) return true
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return false
}

async function write(page: Page, text: string) {
  await page.locator('[name="message"]').fill(text)
  await page.locator('[name="message"]').press('Enter')
  await page.getByTestId('message').filter({ hasText: text }).waitFor()
}

test.group('Browser: chat notifications', (group) => {
  group.each.teardown(async () => {
    for (const context of contexts.splice(0)) await context.close()
  })
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('the app notifies by default, and the chat menu turns it off and on', async ({
    browser,
    assert,
    cleanup,
  }) => {
    const push = PushService.fake()
    cleanup(push.restore)
    const grace = await person(browser, 'grace@example.com', 'Grace Hopper')
    const ada = await person(browser, 'ada@example.com', 'Ada Lovelace', true)

    await ada.locator('[name="recipient"]').fill('grace@example.com')
    await ada.locator('[name="recipient"]').press('Enter')
    await write(ada, 'Hello Grace')
    // Nothing to answer first: the new chat is linked to the phone by itself.
    assert.isTrue(await linked(true))

    await grace.getByTestId('chat-link').click()
    await write(grace, 'Hi Ada')
    assert.isTrue(await settle(() => push.notified.includes(PHONE)))
    // Browsers can't get notifications, and have room for the buttons in a row.
    assert.isFalse(await grace.getByTestId('notify-toggle').isVisible())
    assert.isFalse(await grace.getByTestId('chat-actions').isVisible())
    assert.isTrue(await grace.getByTestId('open-name').isVisible())

    // At phone width the buttons are in one menu.
    const menu = ada.getByTestId('chat-actions')
    assert.isFalse(await ada.getByTestId('open-name').isVisible())
    await menu.click()
    await ada.getByRole('menuitem', { name: 'Turn off notifications' }).click()
    assert.isTrue(await linked(false))

    // It stays off, and comes back on from the same menu.
    await ada.reload()
    await menu.click()
    await ada.getByRole('menuitem', { name: 'Turn on notifications' }).click()
    assert.isTrue(await linked(true))

    // The other items open their panels.
    await menu.click()
    await ada.getByTestId('open-retention').click()
    await ada.getByTestId('open-retention').waitFor({ state: 'hidden' })
    await menu.click()
    await ada.getByRole('menuitem', { name: 'Verify encryption' }).click()
    assert.isFalse(await ada.getByRole('menu').isVisible())
  })

  test('previews show the name and message unless hidden, for all chats or one', async ({
    browser,
    assert,
  }) => {
    const grace = await person(browser, 'grace@example.com', 'Grace Hopper')
    const ada = await person(browser, 'ada@example.com', 'Ada Lovelace', true)
    await ada.locator('[name="recipient"]').fill('grace@example.com')
    await ada.locator('[name="recipient"]').press('Enter')
    await write(ada, 'Hello Grace')
    await grace.getByTestId('chat-link').click()
    await write(grace, 'Hi Ada')
    await ada.getByTestId('message').filter({ hasText: 'Hi Ada' }).waitFor()

    /** What the notification extension would read from the Keychain. */
    const saved = async (expected: { name: boolean; text: boolean } | null) => {
      for (let i = 0; i < 200; i++) {
        const json = await ada.evaluate(() => sessionStorage.getItem('fake-previews'))
        const chats = json ? (JSON.parse(json) as { name: boolean; text: boolean }[]) : []
        const shown = chats.length ? { name: chats[0].name, text: chats[0].text } : null
        if (JSON.stringify(shown) === JSON.stringify(expected)) return true
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      return false
    }
    assert.isTrue(await saved({ name: true, text: true }), 'both by default')
    const url = ada.url()

    // For every chat, in Settings.
    await ada.goto('/settings/messages')
    await ada.getByTestId('preview-text').uncheck()
    assert.isTrue(await saved({ name: true, text: false }))

    // And for this one, in its menu.
    await ada.goto(url)
    await ada.getByTestId('chat-actions').click()
    await ada.getByRole('menuitem', { name: 'Notification previews' }).click()
    const panel = ada.getByTestId('preview-panel')
    await panel.getByTestId('preview-text').selectOption('show')
    assert.isTrue(await saved({ name: true, text: true }))
    await panel.getByTestId('preview-name').selectOption('hide')
    await panel.getByTestId('preview-text').selectOption('hide')
    // Nothing to show here: its key isn't kept at all.
    assert.isTrue(await saved(null))
  })
})
