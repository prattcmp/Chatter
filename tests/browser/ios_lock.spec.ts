import { test } from '@japa/runner'
import type { BrowserContext, Page } from 'playwright'
import env from '#start/env'
import E2eeDevice from '#models/e2ee_device'
import User from '#models/user'
import { givePassword, overrideConfig, resetDatabase } from '#tests/helpers'
import { fill, follow, logOut, submit } from './helpers.js'

/**
 * The iOS app's PIN lock and saved password, with a stand-in for its
 * Keychain plugin (mobile/ios/App/App/SecureStorePlugin.swift). What it keeps
 * survives reloads; `relaunch` also forgets the unlocked key, as quitting does.
 */
function fakeIosApp() {
  // Runs in the page, where globalThis is the window.
  const win = globalThis as any
  const load = () => JSON.parse(localStorage.getItem('fake-keychain') ?? '{}')
  const methods: Record<string, (o: any, k: any) => unknown> = {
    pinKey: ({ account }, k) => {
      const pin = k[`pin/${account}`]
      return { exists: !!pin, key: pin && k.unlocked ? pin.key : null }
    },
    createPin: ({ account, pin }, k) => {
      const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
      k[`pin/${account}`] = { pin, key, left: 10 }
      k.unlocked = true
      return { key }
    },
    unlockPin: ({ account, pin }, k) => {
      const saved = k[`pin/${account}`]
      if (!saved) return { key: null, triesLeft: 0 }
      if (saved.pin === pin) {
        saved.left = 10
        k.unlocked = true
        return { key: saved.key, triesLeft: 10 }
      }
      if (!--saved.left) delete k[`pin/${account}`]
      return { key: null, triesLeft: saved.left }
    },
    changePin: ({ account, current, pin }, k) => {
      const result = methods.unlockPin({ account, pin: current }, k) as { key: string | null }
      if (result.key) k[`pin/${account}`].pin = pin
      return result
    },
    removePin: ({ account }, k) => void delete k[`pin/${account}`],
    passwordStatus: ({ account }, k) => ({ available: true, saved: !!k[`password/${account}`] }),
    savePassword: ({ account, password }, k) => void (k[`password/${account}`] = password),
    readPassword: ({ account }, k) => ({ password: k[`password/${account}`] ?? null }),
    removePassword: ({ account }, k) => void delete k[`password/${account}`],
    // The server's cookies, as the bundled app keeps them (lib/session_jar.ts).
    readSession: (_o, k) => ({ jar: k.session ?? null }),
    saveSession: ({ jar }, k) => void (k.session = jar),
    removeSession: (_o, k) => void delete k.session,
  }
  win.webkit = { messageHandlers: { bridge: { postMessage() {} } } }
  win.Capacitor = {
    PluginHeaders: [
      {
        name: 'SecureStore',
        methods: Object.keys(methods).map((name) => ({ name, rtype: 'promise' })),
      },
      // Offered like in the app; these tests choose a password instead.
      { name: 'Passkey', methods: [{ name: 'create', rtype: 'promise' }] },
      // What the share extension left (ShareInboxPlugin.swift), from 'fake-share'.
      {
        name: 'ShareInbox',
        methods: [
          { name: 'take', rtype: 'promise' },
          { name: 'addListener', rtype: 'callback' },
          { name: 'removeListener', rtype: 'promise' },
        ],
      },
    ],
    nativeCallback: () => 'callback',
    async nativePromise(plugin: string, method: string, options: unknown) {
      if (plugin === 'ShareInbox') {
        const share = localStorage.getItem('fake-share')
        localStorage.removeItem('fake-share')
        return method === 'take' && share ? JSON.parse(share) : {}
      }
      const keychain = load()
      // The PIN and password items fail; the session is a separate item.
      if (keychain.broken && !method.endsWith('Session')) throw new Error('Keychain error')
      const result = methods[method](options, keychain)
      localStorage.setItem('fake-keychain', JSON.stringify(keychain))
      return result
    },
  }
}

const contexts: BrowserContext[] = []

async function openApp(browser: { newContext: (options?: object) => Promise<BrowserContext> }) {
  const context = await browser.newContext({ baseURL: env.get('APP_URL') })
  contexts.push(context)
  context.setDefaultTimeout(20_000)
  await context.addInitScript(fakeIosApp)
  return context.newPage()
}

const keychain = (page: Page): Promise<Record<string, any>> =>
  page.evaluate(() => JSON.parse(localStorage.getItem('fake-keychain') ?? '{}'))

async function relaunch(page: Page, change: Record<string, unknown> = {}) {
  await page.evaluate((more) => {
    const k = JSON.parse(localStorage.getItem('fake-keychain') ?? '{}')
    localStorage.setItem('fake-keychain', JSON.stringify({ ...k, unlocked: false, ...more }))
  }, change)
  await page.goto('/chats')
}

async function toPasswordStep(page: Page) {
  await page.goto('/login?method=email')
  await fill(page, 'email', 'ada@example.com')
  await submit(page, '/login')
  await page.waitForURL('**/auth/check-email')
  await follow(page, '/login/password')
  await page.waitForURL('**/login/password')
}

/** Signs in, optionally saving the password, and turns on encryption. */
async function setUp(page: Page, { save = false } = {}) {
  await givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada Lovelace' }))
  await toPasswordStep(page)
  await fill(page, 'password', 'secret-password')
  if (save) await page.locator('[name="savePassword"]').check()
  await submit(page, '/login/password')
  await page.waitForURL('**/chats')
  await page.getByTestId('e2ee-start').click()
  await page.getByTestId('e2ee-use-password').click()
  await page.getByTestId('e2ee-choose-password-setup').click()
  await page.getByTestId('e2ee-recovery-saved').click()
  await unlocked(page)
}

const unlocked = (page: Page) => page.locator('[name="message"]').waitFor()

async function setPin(page: Page, pin: string, current?: string) {
  await page.goto('/settings/security')
  if (current) await fill(page, 'currentPin', current)
  await fill(page, 'newPin', pin)
  await fill(page, 'newPinAgain', pin)
  await page.getByTestId('pin-save').click()
  await page.locator('[name="newPin"]:not([disabled])').waitFor()
  await page.waitForFunction(
    () => !(globalThis as any).document.querySelector('[name="newPin"]').value
  )
}

async function enterPin(page: Page, pin: string) {
  await fill(page, 'e2eePin', pin)
  await page.locator('[name="e2eePin"]').press('Enter')
}

const activeDevices = () => E2eeDevice.query().whereNull('revokedAt')

test.group('Browser: iOS app lock', (group) => {
  group.each.teardown(async () => {
    for (const context of contexts.splice(0)) await context.close()
  })
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('the PIN is asked for on launch, not on a reload, and can be changed and turned off', async ({
    browser,
    assert,
  }) => {
    const page = await openApp(browser)
    await setUp(page)
    const [device] = await activeDevices()
    await setPin(page, '1234')

    await page.goto('/chats')
    await unlocked(page)

    await relaunch(page)
    await enterPin(page, '9999')
    await page.getByRole('alert').filter({ hasText: '9' }).waitFor()
    await enterPin(page, '1234')
    await unlocked(page)

    await setPin(page, '567890', '1234')
    await relaunch(page)
    await enterPin(page, '567890')
    await unlocked(page)

    await page.goto('/settings/security')
    await fill(page, 'currentPin', '567890')
    await page.getByTestId('pin-remove').click()
    await page.locator('[name="currentPin"]').waitFor({ state: 'detached' })
    await relaunch(page)
    await unlocked(page)

    // The same device all along: its keys were moved, never lost.
    const devices = await activeDevices()
    assert.deepEqual(
      devices.map((d) => d.publicId),
      [device.publicId]
    )
    assert.notProperty(await keychain(page), `pin/u${device.userId}`)
  }).timeout(90_000)

  test('a Keychain error keeps everything, and the PIN still works after it', async ({
    browser,
    assert,
  }) => {
    const page = await openApp(browser)
    await setUp(page)
    const [device] = await activeDevices()
    await setPin(page, '1234')

    await relaunch(page, { broken: true })
    await enterPin(page, '1234')
    await page.getByRole('alert').filter({ hasText: 'Keychain error' }).waitFor()

    await relaunch(page, { broken: false })
    await enterPin(page, '1234')
    await unlocked(page)
    const devices = await activeDevices()
    assert.deepEqual(
      devices.map((d) => d.publicId),
      [device.publicId]
    )
  }).timeout(90_000)

  test('without the PIN, the saved password unlocks and replaces the device', async ({
    browser,
    assert,
  }) => {
    const page = await openApp(browser)
    await setUp(page, { save: true })
    const passkeyOffer = page.getByTestId('e2ee-skip-passkey')

    // Forgotten.
    await setPin(page, '1234')
    await relaunch(page)
    await page.locator('details:has([data-testid="e2ee-forget-pin"]) summary').click()
    await page.getByTestId('e2ee-forget-pin').click()
    await page.getByTestId('use-saved-password').click()
    await passkeyOffer.click()
    await unlocked(page)
    assert.lengthOf(await activeDevices(), 1)

    // Guessed too often.
    await setPin(page, '1234')
    await relaunch(page)
    for (let left = 9; left >= 1; left--) {
      await enterPin(page, '0000')
      await page
        .getByRole('alert')
        .filter({ hasText: new RegExp(`\\b${left}\\b`) })
        .waitFor()
    }
    await enterPin(page, '0000')
    await page.getByTestId('use-saved-password').click()
    await passkeyOffer.click()
    await unlocked(page)
    assert.lengthOf(await activeDevices(), 1)
  }).timeout(90_000)

  test('logging out while PIN-locked revokes the device and clears the Keychain', async ({
    browser,
    assert,
  }) => {
    const page = await openApp(browser)
    await setUp(page, { save: true })
    await setPin(page, '1234')
    await relaunch(page)
    await page.locator('[name="e2eePin"]').waitFor()
    await logOut(page)
    await page.waitForURL('**/login')

    assert.lengthOf(await activeDevices(), 0)
    // Only a signed-out session (the next sign-in's CSRF token) is left.
    const { session, ...left } = await keychain(page)
    assert.deepEqual(left, { unlocked: false })
    const jar = JSON.parse(session ?? '{}')
    assert.notProperty(jar, 'remember_web')
  }).timeout(90_000)

  test('the saved password signs in, and follows a password change', async ({
    browser,
    assert,
  }) => {
    const page = await openApp(browser)
    await setUp(page, { save: true })
    await page.goto('/settings/security')
    await page.getByTestId('saved-password-remove').waitFor()
    await fill(page, 'currentPassword', 'secret-password')
    await fill(page, 'password', 'another-password')
    await fill(page, 'passwordConfirmation', 'another-password')
    await submit(page, '/settings/security/password')
    await page.waitForFunction(() =>
      (localStorage.getItem('fake-keychain') ?? '').includes('another-password')
    )

    // Signed out by the server, not by choice: the saved password stays.
    // (Cookies where the app loads the site; the Keychain jar where it's bundled.)
    await page.context().clearCookies()
    await page.evaluate(() => {
      const k = JSON.parse(localStorage.getItem('fake-keychain') ?? '{}')
      delete k.session
      localStorage.setItem('fake-keychain', JSON.stringify(k))
    })
    await toPasswordStep(page)
    await page.getByTestId('use-saved-password').click()
    await page.waitForURL('**/chats')
    await unlocked(page)

    await page.goto('/settings/security')
    await page.getByTestId('saved-password-remove').click()
    await page.locator('[name="passwordToSave"]').waitFor()
    assert.notProperty(await keychain(page), 'password/ada@example.com')
    await fill(page, 'passwordToSave', 'not-my-password')
    await page.locator('[name="passwordToSave"]').press('Enter')
    await page.getByRole('alert').waitFor()
    assert.notProperty(await keychain(page), 'password/ada@example.com')
  }).timeout(90_000)

  test('a link and photo shared from another app wait in the chat chosen for them', async ({
    browser,
    assert,
  }) => {
    const page = await openApp(browser)
    await setUp(page)

    // Shared from Photos with a caption while the app was elsewhere.
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    await page.goto('/settings/security')
    await page.evaluate(
      (image) =>
        localStorage.setItem('fake-share', JSON.stringify({ text: 'Look at this', image })),
      png
    )
    await page.reload()
    await page.waitForURL('**/chats')
    await page.getByTestId('share-banner').filter({ hasText: 'a photo' }).waitFor()

    // Nothing is sent: it waits in the new chat's box.
    await page.getByRole('button', { name: 'New chat' }).click()
    await page.getByTestId('composer-image').waitFor()
    assert.equal(await page.locator('[name="message"]').inputValue(), 'Look at this')
    assert.equal(await page.getByTestId('share-banner').count(), 0)

    // A share can also be dropped.
    await page.evaluate(() =>
      localStorage.setItem('fake-share', JSON.stringify({ text: 'https://example.com/a' }))
    )
    await page.reload()
    await page.getByTestId('share-banner').filter({ hasText: 'a link' }).waitFor()
    await page.getByRole('button', { name: "Don't send it" }).click()
    await page.getByTestId('share-banner').waitFor({ state: 'detached' })
    assert.equal(await page.locator('[name="message"]').inputValue(), '')
  }).timeout(60_000)

  test('a share made while locked waits in the chat picked for it, once unlocked', async ({
    browser,
    assert,
  }) => {
    await User.create({ email: 'grace@example.com', fullName: 'Grace Hopper' })
    const page = await openApp(browser)
    await setUp(page)
    // A chat to pick: Ada writes to Grace.
    await page.locator('[name="recipient"]').fill('grace@example.com')
    await page.locator('[name="recipient"]').press('Enter')
    await fill(page, 'message', 'Hello Grace')
    await page.locator('[name="message"]').press('Enter')
    await page.waitForURL(/\/chats#/)
    await page.getByTestId('message').filter({ hasText: 'Hello Grace' }).waitFor()
    await setPin(page, '1234')

    // Shared from Safari while the app was closed: it opens locked, on a new chat.
    await page.evaluate(() =>
      localStorage.setItem('fake-share', JSON.stringify({ text: 'https://example.com/a' }))
    )
    await relaunch(page)
    await page.getByTestId('share-banner').filter({ hasText: 'a link' }).waitFor()
    await enterPin(page, '1234')
    await unlocked(page)

    // Picking Grace's chat leaves the new chat's box, which mustn't take the link with it.
    await page.getByTestId('chat-link').click()
    await page.waitForURL(/\/chats#/)
    await page.getByTestId('message').filter({ hasText: 'Hello Grace' }).waitFor()
    await page.waitForFunction(
      () =>
        (globalThis as any).document.querySelector('[name="message"]').value ===
        'https://example.com/a'
    )
    assert.equal(await page.getByTestId('share-banner').count(), 0)

    // Or picked by typing them into a new chat: that opens their chat, and
    // what's in the box goes along.
    await fill(page, 'message', '')
    await page.evaluate(() =>
      localStorage.setItem('fake-share', JSON.stringify({ text: 'https://example.com/b' }))
    )
    await page.goto('/chats')
    await page.getByTestId('share-banner').filter({ hasText: 'a link' }).waitFor()
    await page.getByRole('button', { name: 'New chat' }).click()
    await page.waitForFunction(
      () =>
        (globalThis as any).document.querySelector('[name="message"]').value ===
        'https://example.com/b'
    )
    await page.locator('[name="recipient"]').fill('grace@example.com')
    await page.locator('[name="recipient"]').press('Enter')
    await page.waitForURL(/\/chats#/)
    await page.getByTestId('message').filter({ hasText: 'Hello Grace' }).waitFor()
    await page.waitForFunction(
      () =>
        (globalThis as any).document.querySelector('[name="message"]').value ===
        'https://example.com/b'
    )
  }).timeout(90_000)
})
