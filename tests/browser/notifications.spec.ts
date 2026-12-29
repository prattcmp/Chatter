import { test } from '@japa/runner'
import type { BrowserContext, Page } from 'playwright'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import User from '#models/user'
import PushService from '#services/push_service'
import { storeRawMessage } from '#services/mail/mail_store'
import { settle } from '#tests/e2ee_helpers'
import { givePassword, withSignIn } from '#tests/helpers'
import { rawMessage } from '#tests/imap'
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
        // so does what the notification extension needs to find a chat.
        {
          name: 'SecureStore',
          methods: [
            method('readSession'),
            method('saveSession'),
            method('removeSession'),
            method('saveNotificationChats'),
            method('removeNotificationChats'),
          ],
        },
        // Reminders about unread messages, scheduled on the phone.
        {
          name: 'FollowUps',
          methods: [
            method('configure'),
            method('list'),
            method('cancel'),
            method('showing'),
            method('reset'),
            method('addListener', 'callback'),
            method('removeListener', 'callback'),
          ],
        },
        // The number on the app's icon.
        {
          name: 'IconBadge',
          methods: [method('chats'), method('mail'), method('clear')],
        },
        // Offered like in the app; these tests choose a password instead.
        { name: 'Passkey', methods: [method('create')] },
      ],
      async nativePromise(
        plugin: string,
        name: string,
        options: {
          jar?: string
          chats?: string
          on?: string[]
          thread?: string | null
          unread?: string[]
          server?: number
        }
      ) {
        if (plugin === 'SecureStore') {
          if (name === 'saveSession') sessionStorage.setItem('fake-session', options.jar ?? '')
          if (name === 'removeSession') sessionStorage.removeItem('fake-session')
          if (name === 'saveNotificationChats') sessionStorage.setItem('fake-chats', options.chats!)
          if (name === 'removeNotificationChats') sessionStorage.removeItem('fake-chats')
          return { jar: sessionStorage.getItem('fake-session') }
        }
        if (plugin === 'FollowUps') {
          if (name === 'configure') sessionStorage.setItem('fake-follow-ups', options.on!.join(' '))
          if (name === 'showing') sessionStorage.setItem('fake-showing', options.thread ?? '')
          return { pending: [], series: [] }
        }
        if (plugin === 'IconBadge') {
          if (name === 'chats') sessionStorage.setItem('fake-badge', options.unread!.join(' '))
          if (name === 'mail') sessionStorage.setItem('fake-badge-mail', String(options.server))
          if (name === 'clear') sessionStorage.setItem('fake-badge', 'cleared')
          return {}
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
  withSignIn(group)

  test('the app notifies by default, reminders can be chosen, the chat menu turns it off and on', async ({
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
    await ada.getByTestId('message').filter({ hasText: 'Hi Ada' }).waitFor()
    const url = ada.url()
    // Browsers can't get notifications, and have room for the buttons in a row.
    assert.isFalse(await grace.getByTestId('notify-toggle').isVisible())
    assert.isFalse(await grace.getByTestId('chat-actions').isVisible())
    assert.isTrue(await grace.getByTestId('open-name').isVisible())

    /** Waits until `key` in the fake app's storage is what `expected` says. */
    const stored = async (key: string, expected: (value: string | null) => boolean) => {
      for (let i = 0; i < 200; i++) {
        if (expected(await ada.evaluate((k) => sessionStorage.getItem(k), key))) return true
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      return false
    }

    // What the notification extension gets: which chat, and nothing about who or what.
    assert.isTrue(
      await stored('fake-chats', (json) => {
        const chats = json ? (JSON.parse(json) as Record<string, unknown>[]) : []
        return chats.length === 1 && Object.keys(chats[0]).sort().join() === 'rings,thread'
      })
    )
    // The open chat is on screen, so its new messages need no reminders.
    assert.isTrue(await stored('fake-showing', (thread) => Boolean(thread)))

    // Read as it came, so the app's icon has nothing. With the app on another
    // tab, a new message puts its chat there, until it's read.
    const [notified] = JSON.parse(
      (await ada.evaluate(() => sessionStorage.getItem('fake-chats')))!
    ) as { thread: string }[]
    assert.isTrue(await stored('fake-badge', (unread) => unread === ''))
    await ada.goto('/settings/messages')
    await write(grace, 'Are you there?')
    await write(grace, 'Ada?')
    assert.isTrue(await stored('fake-badge', (unread) => unread === notified.thread))
    await ada.goto(url)
    await ada.getByTestId('message').filter({ hasText: 'Ada?' }).waitFor()
    assert.isTrue(await stored('fake-badge', (unread) => unread === ''))

    // Reminders: the first three by default, any of them on or off in Settings.
    assert.isTrue(await stored('fake-follow-ups', (on) => on === '10m 1h 24h'))
    await ada.goto('/settings/messages')
    assert.isTrue(await stored('fake-showing', (thread) => thread === ''))
    await ada.getByTestId('follow-up-10m').uncheck()
    assert.isTrue(await stored('fake-follow-ups', (on) => on === '1h 24h'))
    await ada.getByTestId('follow-up-1mo').check()
    assert.isTrue(await stored('fake-follow-ups', (on) => on === '1h 24h 1mo'))
    await ada.reload()
    assert.isFalse(await ada.getByTestId('follow-up-10m').isChecked())
    assert.isTrue(await ada.getByTestId('follow-up-1mo').isChecked())

    // At phone width the buttons are in one menu.
    await ada.goto(url)
    await ada.getByTestId('message').filter({ hasText: 'Hi Ada' }).waitFor()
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

  test('unread mail counts on the icon, and signing out clears it', async ({ browser, assert }) => {
    const ada = await person(browser, 'ada@example.com', 'Ada Lovelace', true)
    const user = await User.findByOrFail('email', 'ada@example.com')
    const badge = async (key: string, expected: string) => {
      for (let i = 0; i < 200; i++) {
        if ((await ada.evaluate((k) => sessionStorage.getItem(k), key)) === expected) return true
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      return false
    }
    for (const n of [1, 2]) {
      await storeRawMessage(user.id, Buffer.from(rawMessage(n)), {
        folder: 'inbox',
        source: 'imap',
      })
    }
    await ada.goto('/mail')
    assert.isTrue(await badge('fake-badge-mail', '2'))
    await ada.getByText('Outside message 2').first().click()
    assert.isTrue(await badge('fake-badge-mail', '1'))

    await ada.getByTestId('account-menu').click()
    await submit(ada, '/logout')
    assert.isTrue(await badge('fake-badge', 'cleared'))
  })
})
