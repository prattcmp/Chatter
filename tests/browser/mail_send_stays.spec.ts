import { test } from '@japa/runner'
import type { Page } from 'playwright'
import { storeRawMessage } from '#services/mail/mail_store'
import { freshMail, localUser, posted } from '#tests/email_helpers'
import { rawMessage } from '#tests/imap'

/** Email with one message in `folder`, on a screen this wide. */
async function openFolder(
  visit: (url: string) => Promise<Page>,
  folder: 'inbox' | 'archive',
  { width = 1280, undo = 0 } = {}
) {
  const user = await localUser()
  await storeRawMessage(user.id, rawMessage(1), { folder, source: 'imap' })
  const page = await visit('/settings')
  await page.setViewportSize({ width, height: 844 })
  await page.evaluate((s) => localStorage.setItem('chatter.mail.undoSeconds', String(s)), undo)
  await page.goto(`/mail/${folder}`)
  await page.getByTestId('message-row').waitFor()
  return page
}

const pathOf = (page: Page) => new URL(page.url()).pathname

/** The composer has a draft with an id, beside `folder`. */
const composing = (page: Page, folder: string) =>
  page.waitForURL((url) => new RegExp(`^/mail/${folder}/compose/\\d+$`).test(url.pathname))

async function send(page: Page) {
  await page.getByTestId('send').click()
  await page.getByTestId('composer').waitFor({ state: 'detached' })
}

/** Sending an email leaves the folder that was open as it was. */
test.group('Browser: the folder open after sending an email', (group) => {
  freshMail(group)

  test('a reply goes back to it, on a screen {width} wide')
    .with([{ width: 390 }, { width: 1280 }])
    .run(async ({ visit, assert }, { width }) => {
      const page = await openFolder(visit, 'archive', { width })
      await page.getByTestId('message-row').click()
      await page.getByTestId('reply').click()
      await composing(page, 'archive')

      await send(page)
      assert.equal(pathOf(page), '/mail/archive')
      await page.getByTestId('message-row').getByText('Outside message 1').waitFor()
      assert.lengthOf(posted(), 1)
    })

  test('a new message does too', async ({ visit, assert }) => {
    const page = await openFolder(visit, 'archive')
    await page.getByTestId('new-message').click()
    await page.locator('[name="to"]').fill('grace@example.com')
    await page.locator('[name="subject"]').fill('Hello')
    await composing(page, 'archive')

    await send(page)
    assert.equal(pathOf(page), '/mail/archive')
  })

  test('undone from another tab, it opens beside the folder that was open', async ({
    visit,
    assert,
  }) => {
    const page = await openFolder(visit, 'archive', { undo: 30 })
    await page.getByTestId('message-row').click()
    await page.getByTestId('reply').click()
    await composing(page, 'archive')
    await send(page)

    await page.locator('a[href="/calendar"]:visible').first().click()
    await page.waitForURL('**/calendar**')
    await page.getByRole('button', { name: 'Undo' }).click()
    await composing(page, 'archive')
    assert.lengthOf(posted(), 0)
  })

  test('a draft from a window of its own opens beside the folder open here', async ({
    visit,
    assert,
  }) => {
    const page = await openFolder(visit, 'archive')
    await page.getByTestId('message-row').click()
    await page.getByTestId('reply').click()
    await composing(page, 'archive')
    const id = pathOf(page).split('/').pop()
    await page.goto('/mail/archive')
    await page.getByTestId('message-row').waitFor()

    // What that window's "Open in the main window" sends (frontend/mail/lib/windows.ts).
    await page.evaluate(
      (path) => window.postMessage({ type: 'chatter:open', path }, location.origin),
      `/mail/compose/${id}`
    )
    await composing(page, 'archive')
    await send(page)
    assert.equal(pathOf(page), '/mail/archive')
  })

  test('a draft opened from Drafts goes back to Drafts', async ({ visit, assert }) => {
    const page = await openFolder(visit, 'inbox')
    await page.getByTestId('message-row').click()
    await page.getByTestId('reply').click()
    await composing(page, 'inbox')

    await page.goto('/mail/drafts')
    await page.getByTestId('message-row').click()
    await composing(page, 'drafts')
    await send(page)
    assert.equal(pathOf(page), '/mail/drafts')
  })
})
