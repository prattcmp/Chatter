import { test } from '@japa/runner'
import type { Page } from 'playwright'
import MailAccount from '#models/mail/mail_account'
import { drainBackground } from '#services/mail/background'
import MailSyncService from '#services/mail/mail_sync_service'
import { freshMail, localUser } from '#tests/email_helpers'
import { imapAccount, rawMessage, startImapServer } from '#tests/imap'

type Point = { x: number; y: number }

/** A finger on the page. Playwright's own can only tap. */
async function finger(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: Point[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  return {
    /** Puts it down at `from` and moves it by `by`, a little at a time, as a finger does. */
    async drag(from: Point, by: Partial<Point>, steps = 12) {
      await send('touchStart', [from])
      for (let i = 1; i <= steps; i++) {
        const [x, y] = [by.x ?? 0, by.y ?? 0].map((way) => (way * i) / steps)
        await send('touchMove', [{ x: from.x + x, y: from.y + y }])
      }
    },
    lift: () => send('touchEnd', []),
  }
}

/** Email on a phone, with `count` messages, once the check it starts with is done. */
async function openInbox(
  visit: (url: string) => Promise<Page>,
  cleanup: (handler: () => Promise<void>) => void,
  count = 30
) {
  const imap = await startImapServer(
    Array.from({ length: count }, (_, i) => ({ raw: rawMessage(i + 1) })),
    { Archive: { specialUse: '\\Archive' } }
  )
  cleanup(() => imap.close())
  const user = await localUser({ account: false })
  const account = await MailAccount.create({
    userId: user.id,
    isDefault: true,
    ...imapAccount(imap.port),
  })
  await MailSyncService.sync(await MailAccount.findOrFail(account.id))
  await drainBackground()

  const page = await visit('/settings')
  await page.setViewportSize({ width: 390, height: 844 })
  const checks: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/mail/sync')) {
      checks.push(request.url())
    }
  })
  const first = page.waitForResponse('**/api/mail/sync')
  await page.goto('/mail/inbox')
  await first
  await page.getByTestId('message-row').first().waitFor()
  await page.locator('[data-testid="refresh"] svg:not(.animate-spin)').waitFor()
  checks.length = 0

  const list = page.getByTestId('message-list')
  const box = (await list.boundingBox())!
  return { imap, page, checks, list, top: { x: box.x + box.width / 2, y: box.y + 40 } }
}

/** How far down the list is drawn from where it rests. */
const pulledBy = (page: Page) =>
  page.getByTestId('message-list').evaluate((list) => {
    const rest = list.getBoundingClientRect().top - list.scrollTop
    return Math.round(list.firstElementChild!.getBoundingClientRect().top - rest)
  })

/** Pulling the email list down checks for new mail, as in other mail apps. */
test.group('Browser: pulling the email list down', (group) => {
  freshMail(group)

  test('checks for new mail, and waits for it', async ({ visit, assert, cleanup }) => {
    const { imap, page, checks, top } = await openInbox(visit, cleanup)
    imap.deliver(rawMessage(99))
    // The check takes until it's let through.
    const { promise: held, resolve: letThrough } = Promise.withResolvers<void>()
    await page.route('**/api/mail/sync', async (route) => {
      await held
      await route.continue()
    })

    const touch = await finger(page)
    await touch.drag(top, { y: 200 })
    assert.equal(await pulledBy(page), 96)
    assert.lengthOf(checks, 0, 'nothing until the finger lets go')
    await touch.lift()

    const mark = page.getByTestId('pull-to-check')
    await mark.locator('svg.animate-spin').waitFor()
    await page.waitForTimeout(300)
    assert.equal(await pulledBy(page), 48)

    letThrough()
    await page.getByTestId('message-row').getByText('Message 99').waitFor()
    await mark.locator('svg:not(.animate-spin)').waitFor()
    await page.waitForTimeout(300)
    assert.equal(await pulledBy(page), 0)
    assert.lengthOf(checks, 1)
    assert.match(page.url(), /\/mail\/inbox$/, 'no message opened')
  })

  test('waits for the Inbox alone, and the other folders follow', async ({
    visit,
    assert,
    cleanup,
  }) => {
    const { imap, page, checks, top } = await openInbox(visit, cleanup)
    imap.deliver(rawMessage(98), 'Archive')
    imap.deliver(rawMessage(99))
    const { reached, letThrough } = imap.hold(/EXAMINE "?Archive/)

    const touch = await finger(page)
    await touch.drag(top, { y: 200 })
    await touch.lift()
    await page.getByTestId('message-row').getByText('Message 99').waitFor()
    await page.getByTestId('pull-to-check').locator('svg:not(.animate-spin)').waitFor()
    await page.locator('[data-testid="refresh"] svg:not(.animate-spin)').waitFor()
    await reached

    // What comes in later shows in the folder that's open by then, without asking again.
    await page.locator('a[href="/mail/archive"]').first().dispatchEvent('click')
    await page.waitForURL('**/mail/archive')
    assert.equal(await page.getByTestId('message-row').count(), 0)
    letThrough()
    await page.getByTestId('message-row').getByText('Message 98').waitFor()
    assert.lengthOf(checks, 1)
  })

  test('in another folder, it waits for that one', async ({ visit, assert, cleanup }) => {
    const { imap, page, checks, top } = await openInbox(visit, cleanup)
    await page.goto('/mail/archive')
    await page.getByText('Nothing archived.').waitFor()
    await page.locator('[data-testid="refresh"] svg:not(.animate-spin)').waitFor()
    checks.length = 0
    imap.deliver(rawMessage(98), 'Archive')
    const { reached, letThrough } = imap.hold(/EXAMINE "?Archive/)

    const touch = await finger(page)
    await touch.drag(top, { y: 200 })
    await touch.lift()
    await reached
    const mark = page.getByTestId('pull-to-check')
    await page.waitForTimeout(300)
    await mark.locator('svg.animate-spin').waitFor()
    letThrough()
    await page.getByTestId('message-row').getByText('Message 98').waitFor()
    await mark.locator('svg:not(.animate-spin)').waitFor()
    assert.lengthOf(checks, 1)
  })

  test('not when it’s pulled a little, pushed back up, or swiped sideways', async ({
    visit,
    assert,
    cleanup,
  }) => {
    const { page, checks, top } = await openInbox(visit, cleanup)
    const touch = await finger(page)

    await touch.drag(top, { y: 60 })
    assert.equal(await pulledBy(page), 30)
    await touch.lift()
    await page.waitForTimeout(300)
    assert.equal(await pulledBy(page), 0)

    // Sideways marks the message as read or unread, and pulls nothing.
    const dot = page.getByTestId('message-row').first().getByText('Unread', { exact: true })
    const unread = await dot.count()
    await touch.drag(top, { x: 120, y: 30 })
    assert.equal(await pulledBy(page), 0)
    await page.getByTestId('swipe-action').waitFor()
    await touch.lift()
    await dot.waitFor({ state: unread ? 'detached' : 'attached' })

    assert.lengthOf(checks, 0)
  })

  test('from further down, the list scrolls to its top first', async ({
    visit,
    assert,
    cleanup,
  }) => {
    const { page, checks, list, top } = await openInbox(visit, cleanup)
    const touch = await finger(page)

    await list.evaluate((el) => el.scrollTo(0, 400))
    await touch.drag(top, { y: 250 })
    assert.equal(await pulledBy(page), 0)
    assert.isBelow(await list.evaluate((el) => el.scrollTop), 200)
    await touch.lift()
    assert.lengthOf(checks, 0)
  })

  test('during a timed check, that one counts, and says what came', async ({
    visit,
    assert,
    cleanup,
  }) => {
    const { imap, page, checks, top } = await openInbox(visit, cleanup)
    imap.deliver(rawMessage(99))
    const { promise: held, resolve: letThrough } = Promise.withResolvers<void>()
    await page.route('**/api/mail/sync', async (route) => {
      await held
      await route.continue()
    })
    // Opening the app checks by itself, saying nothing.
    const timed = page.waitForRequest('**/api/mail/sync')
    await page.reload()
    await timed
    await page.getByTestId('message-row').first().waitFor()

    const touch = await finger(page)
    await touch.drag(top, { y: 200 })
    await touch.lift()
    await page.getByTestId('pull-to-check').locator('svg.animate-spin').waitFor()
    letThrough()
    await page.getByText('1 new message', { exact: true }).waitFor()
    assert.lengthOf(checks, 1)
  })
})
