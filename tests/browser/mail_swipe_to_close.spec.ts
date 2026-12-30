import { test } from '@japa/runner'
import type { BrowserContext, Page } from 'playwright'
import { storeRawMessage } from '#services/mail/mail_store'
import { freshMail, localUser } from '#tests/email_helpers'
import { newBrowser } from './helpers.js'

const PHONE = { width: 393, height: 852 }

const HTML = `<p>Hello from the library.</p>${'<p>We open a new reading room on Saturday.</p>'.repeat(60)}`

async function arrive(userId: number, type: 'text/html' | 'text/plain', body: string) {
  const raw = `From: news@example.com\r\nTo: ada@example.com\r\nSubject: News\r\nMessage-ID: <${Math.random()}@example.com>\r\nContent-Type: ${type}; charset=utf-8\r\n\r\n${body}`
  return (await storeRawMessage(userId, raw, { folder: 'inbox', source: 'imap' }))!
}

/** Enough for the page to take itself for the iOS app, which none of its plugins are in. */
function fakeIosApp() {
  const win = globalThis as any
  win.webkit = { messageHandlers: { bridge: { postMessage() {} } } }
}

const list = (page: Page) => page.getByTestId('message-list')

/**
 * Where the message is once it lies still: its left edge, or null once it's closed.
 */
async function settled(page: Page) {
  const left = async () => {
    const box = await page.getByTestId('message-view').boundingBox()
    return box?.x ?? null
  }
  let last = await left()
  for (let same = 0; same < 5;) {
    await page.waitForTimeout(50)
    const now = await left()
    same = now === last ? same + 1 : 0
    last = now
  }
  return last
}

/** A finger on the screen itself, so what it does is up to the browser, as on a phone. */
async function finger(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  let at = { x: 0, y: 0 }
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd') =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [at] })
  return {
    async down(x: number, y: number) {
      at = { x, y }
      await touch('touchStart')
    },
    /** Moves by this much, in as many steps as it takes. */
    async move(dx: number, dy: number, steps = 10) {
      const from = at
      for (let i = 1; i <= steps; i++) {
        at = { x: from.x + (dx * i) / steps, y: from.y + (dy * i) / steps }
        await touch('touchMove')
        await page.waitForTimeout(16)
      }
    },
    /** Lets go, after a rest, so it isn't also a flick. */
    async up() {
      await page.waitForTimeout(200)
      await touch('touchEnd')
    },
    /** A quick swipe, let go while still moving: `ms` is how long it says it took. */
    async flick(x: number, y: number, dx: number, ms: number) {
      const start = Date.now() / 1000
      const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', part: number) =>
        cdp.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx * part, y }],
          timestamp: start + (ms / 1000) * part,
        })
      await send('touchStart', 0)
      for (let i = 1; i <= 6; i++) await send('touchMove', i / 6)
      await send('touchEnd', 1)
    },
  }
}

/** A left-to-right swipe on an open message closes it (components/swipe_to_close.vue). */
test.group('Browser: swiping an open message away', (group) => {
  freshMail(group)

  async function phone(browser: Parameters<typeof newBrowser>[0], app = true) {
    const context = await newBrowser(browser)
    if (app) await context.addInitScript(fakeIosApp)
    const page = await context.newPage()
    await page.setViewportSize(PHONE)
    return { page, touch: await finger(context, page) }
  }

  test('a swipe that starts on an HTML message follows the finger, and closes it', async ({
    browser,
    assert,
  }) => {
    const user = await localUser()
    const { id } = await arrive(user.id, 'text/html', HTML)
    const { page, touch } = await phone(browser)
    await page.goto(`/mail/inbox/${id}`)
    await page.getByTestId('message-html').contentFrame().locator('p').first().waitFor()
    assert.equal(await settled(page), 0)
    assert.isFalse(await list(page).isVisible())

    await touch.down(60, 600)
    await touch.move(260, 10)
    // The list is there beside it before it's let go.
    assert.isAbove((await page.getByTestId('message-view').boundingBox())!.x, 150)
    assert.isTrue(await list(page).isVisible())
    await touch.up()
    await page.waitForURL('**/mail/inbox')
    await page.getByTestId('message-view').waitFor({ state: 'detached' })
    assert.isTrue(await list(page).isVisible())

    // The next one opens where it should, and closes the same way.
    await page.getByTestId('message-row').click()
    await page.getByTestId('message-view').waitFor()
    assert.equal(await settled(page), 0)
    await touch.down(60, 600)
    await touch.move(260, 10)
    await touch.up()
    await page.waitForURL('**/mail/inbox')
  })

  test('a plain text message closes too, with a short flick', async ({ browser }) => {
    const user = await localUser()
    const { id } = await arrive(user.id, 'text/plain', 'Hello from the library.')
    const { page, touch } = await phone(browser)
    await page.goto(`/mail/inbox/${id}`)
    await page.getByTestId('message-text').waitFor()
    await touch.flick(100, 400, 120, 70)
    await page.waitForURL('**/mail/inbox')
  })

  test('a short swipe, reading on and the toolbar leave it open', async ({ browser, assert }) => {
    const user = await localUser()
    const { id } = await arrive(user.id, 'text/html', HTML)
    const { page, touch } = await phone(browser)
    await page.goto(`/mail/inbox/${id}`)
    await page.getByTestId('message-html').contentFrame().locator('p').first().waitFor()

    // Not far enough: back it goes.
    await touch.down(60, 600)
    await touch.move(90, 0)
    await touch.up()
    assert.equal(await settled(page), 0)
    assert.isFalse(await list(page).isVisible())

    // The other way, there's nothing.
    await touch.down(330, 600)
    await touch.move(-260, 0)
    await touch.up()
    assert.equal(await settled(page), 0)

    // Up, and a little to the side: that's reading on.
    await touch.down(120, 700)
    await touch.move(60, -400)
    await touch.up()
    assert.equal(await settled(page), 0)
    assert.isAbove(await page.locator('article').evaluate((e) => e.scrollTop), 200)

    // The toolbar's buttons scroll sideways themselves.
    const toolbar = page.getByTestId('message-view').locator('> div').first()
    await toolbar.evaluate((e) => {
      e.style.width = '200px'
      e.scrollLeft = 60
    })
    const box = (await toolbar.boundingBox())!
    await touch.down(20, box.y + box.height / 2)
    await touch.move(260, 0)
    await touch.up()
    assert.equal(await settled(page), 0)
    assert.equal(await toolbar.evaluate((e) => e.scrollLeft), 0)
    assert.include(page.url(), `/mail/inbox/${id}`)
  })

  test('not in a browser, nor beside the list on a wide screen', async ({ browser, assert }) => {
    const user = await localUser()
    const { id } = await arrive(user.id, 'text/plain', 'Hello from the library.')
    for (const app of [false, true]) {
      const { page, touch } = await phone(browser, app)
      if (app) await page.setViewportSize({ width: 1024, height: 768 })
      await page.goto(`/mail/inbox/${id}`)
      await page.getByTestId('message-text').waitFor()
      const before = await settled(page)
      const x = app ? 500 : 60
      await touch.down(x, 600)
      await touch.move(260, 0)
      await touch.up()
      assert.equal(await settled(page), before)
      assert.include(page.url(), `/mail/inbox/${id}`)
    }
  })
})
