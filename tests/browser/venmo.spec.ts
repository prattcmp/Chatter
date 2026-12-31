import { test } from '@japa/runner'
import type { Page } from 'playwright'
import { withSignIn } from '#tests/helpers'
import {
  addRecipient,
  chatPathOf,
  closeBrowsers,
  fill,
  message,
  person,
  sendMessage,
} from './helpers.js'

/**
 * Paying with Venmo, up to the address that would open. Venmo itself is
 * never opened: the page's way out is replaced by a list.
 */

/** Keeps what the page would open, instead of opening it. */
function catchOpened() {
  Object.assign(globalThis, {
    opened: [] as unknown[],
    open: (...args: unknown[]) => void (globalThis as any).opened.push(args),
  })
}

/** Makes the page believe it's in the iOS app, on a phone with or without Venmo. */
function pretendToBeTheApp(hasVenmo: boolean) {
  Object.assign(globalThis, {
    webkit: { messageHandlers: { bridge: { postMessage() {} } } },
    Capacitor: {
      PluginHeaders: [{ name: 'AppLauncher', methods: [{ name: 'openUrl', rtype: 'promise' }] }],
      async nativePromise(_plugin: string, _name: string, { url }: { url: string }) {
        ;(globalThis as any).opened.push([url])
        // What iOS answers when no app takes an address: not an error.
        return { completed: hasVenmo || !url.startsWith('venmo:') }
      },
    },
  })
}

const opened = (page: Page) => page.evaluate(() => (globalThis as any).opened as string[][])

async function pay(page: Page, amount: string, note: string) {
  await fill(page, 'venmoAmount', amount)
  await fill(page, 'venmoNote', note)
  await page.getByTestId('venmo-open').click()
}

test.group('Browser: paying with Venmo', (group) => {
  closeBrowsers(group)
  withSignIn(group)

  test('fills in the address that was typed, asks for the rest, and says nothing in the chat', async ({
    browser,
    assert,
  }) => {
    const { page: ada, context } = await person(browser, 'Ada Lovelace')
    await context.addInitScript(catchOpened)
    await ada.reload()
    const button = ada.getByTestId('pay-venmo')
    const panel = ada.getByTestId('venmo-panel')

    // Nobody to pay yet.
    await button.waitFor()
    assert.isTrue(await button.isDisabled())

    // It sits right after the image button.
    const next = await ada.getByTestId('add-image').evaluate((el: any) => {
      let sibling = el.nextElementSibling
      while (sibling?.type === 'file') sibling = sibling.nextElementSibling
      return sibling?.dataset.testid
    })
    assert.equal(next, 'pay-venmo')

    // Changing who it's to while it's open changes who gets paid.
    await addRecipient(ada, 'eve@example.com')
    await button.click()
    await ada.getByTestId('recipient-chip').getByRole('button').click()
    await panel.waitFor({ state: 'hidden' })
    await addRecipient(ada, '(415) 555-0123')
    await panel.waitFor()
    assert.equal(await ada.locator('[name="venmoRecipient"]').inputValue(), '+1 415 555 0123')

    // Nothing opens until everything is there.
    await pay(ada, '0', '')
    assert.equal(await panel.getByRole('alert').count(), 2)
    assert.deepEqual(await opened(ada), [])

    await pay(ada, '12.5', 'Pizza & drinks + tip')
    await panel.waitFor({ state: 'hidden' })
    const [[url, target, features]] = await opened(ada)
    assert.equal(
      url,
      'https://account.venmo.com/pay?txn=pay&recipients=4155550123&amount=12.50&note=Pizza%20%26%20drinks%20%2B%20tip'
    )
    assert.deepEqual([target, features], ['_blank', 'noopener,noreferrer'])
    assert.equal(await ada.getByTestId('message').count(), 0)
  })

  test('someone who wrote first keeps their address, and a group asks who to pay', async ({
    browser,
    assert,
  }) => {
    const { page: ada, context } = await person(browser, 'Ada Lovelace')
    const { page: grace } = await person(browser, 'Grace Hopper')
    await context.addInitScript(catchOpened)

    await addRecipient(grace, 'ada@example.com')
    await sendMessage(grace, 'Hi Ada')
    await ada.getByTestId('chat-link').click()
    await message(ada, 'Hi Ada').waitFor()
    await ada.goto(chatPathOf(ada))
    await ada.reload()
    await ada.getByTestId('pay-venmo').click()
    assert.equal(await ada.locator('[name="venmoRecipient"]').inputValue(), '')
    assert.notInclude(await ada.getByTestId('venmo-panel').innerHTML(), 'grace@example.com')
    await pay(ada, '5', 'Coffee')
    assert.deepEqual(await opened(ada), [])
    await fill(ada, 'venmoRecipient', '@Grace-Hopper')
    await ada.getByTestId('venmo-open').click()
    await ada.getByTestId('venmo-panel').waitFor({ state: 'hidden' })
    const [[url]] = await opened(ada)
    assert.include(url, 'recipients=Grace-Hopper&amount=5.00&')

    // A group: nobody is chosen, and choosing brings that person's address.
    // A new chat (/chats alone reopens the one Grace was in).
    await grace.getByRole('button', { name: 'New chat' }).click()
    await grace.waitForURL((address) => !address.hash)
    await addRecipient(grace, 'ada@example.com')
    await addRecipient(grace, '415 555 0199')
    await grace.getByTestId('pay-venmo').click()
    assert.equal(await grace.locator('[name="venmoPayee"]').inputValue(), '')
    assert.equal(await grace.locator('[name="venmoRecipient"]').count(), 0)
    await grace.locator('[name="venmoPayee"]').selectOption({ index: 2 })
    assert.equal(await grace.locator('[name="venmoRecipient"]').inputValue(), '+1 415 555 0199')
    await grace.locator('[name="venmoPayee"]').selectOption({ index: 1 })
    assert.equal(await grace.locator('[name="venmoRecipient"]').inputValue(), 'ada@example.com')
  })

  for (const hasVenmo of [true, false]) {
    test(`the iPhone app opens ${hasVenmo ? 'Venmo' : "Venmo's website without Venmo"}`, async ({
      browser,
      assert,
    }) => {
      const { page: ada, context } = await person(browser, 'Ada Lovelace', {
        viewport: { width: 393, height: 852 },
      })
      await context.addInitScript(catchOpened)
      await context.addInitScript(pretendToBeTheApp, hasVenmo)
      await ada.reload()
      await addRecipient(ada, 'grace@example.com')
      await ada.getByTestId('pay-venmo').click()
      await pay(ada, '20', 'Rent')
      await ada.getByTestId('venmo-panel').waitFor({ state: 'hidden' })
      const query = 'txn=pay&recipients=grace%40example.com&amount=20.00&note=Rent'
      const app = [`venmo://paycharge?${query}`]
      const web = [`https://account.venmo.com/pay?${query}`]
      assert.deepEqual(await opened(ada), hasVenmo ? [app] : [app, web])
    })
  }
})
