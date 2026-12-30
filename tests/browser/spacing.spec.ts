import { test } from '@japa/runner'
import type { Page } from 'playwright'
import Label from '#models/mail/label'
import { storeRawMessage } from '#services/mail/mail_store'
import { freshMail, localUser } from '#tests/email_helpers'

const SMALL_PHONE = { width: 320, height: 568 }
const COMPUTER = { width: 1280, height: 860 }
/** Apple's smallest target for a finger. */
const FINGER = 44

const setSpacing = async (page: Page, value: 'comfortable' | 'compact') => {
  await page.evaluate((v) => localStorage.setItem('app_density', v), value)
  await page.reload()
  await page.getByTestId('sidebar-label').first().waitFor({ state: 'attached' })
}

/** How tall each folder and label in the sidebar is. */
const rowHeights = (page: Page) =>
  page
    .getByTestId('mail-folders')
    .locator('a')
    .evaluateAll((rows) => rows.map((row) => (row as any).offsetHeight as number))

const height = async (page: Page, testId: string) =>
  (await page.getByTestId(testId).first().boundingBox())!.height

/** Settings → Appearance → Spacing, and room for a finger in the email sidebar. */
test.group('Browser: spacing', (group) => {
  freshMail(group)

  test('folders and labels are easy to press on a phone, however many there are', async ({
    visit,
    assert,
  }) => {
    const user = await localUser()
    await Label.createMany(
      Array.from({ length: 15 }, (_, i) => ({
        userId: user.id,
        name: `Label ${String(i + 1).padStart(2, '0')}`,
        color: 'blue' as const,
      }))
    )
    const page = await visit('/mail')
    await page.setViewportSize(SMALL_PHONE)

    for (const spacing of ['comfortable', 'compact'] as const) {
      await setSpacing(page, spacing)
      const heights = await rowHeights(page)
      assert.isAbove(heights.length, 15)
      assert.isAtLeast(Math.min(...heights), FINGER, spacing)

      // The list scrolls to its last label, which opens.
      await page.getByTestId('sidebar-show').click()
      await page.getByTestId('sidebar-label').last().click()
      await page.waitForURL('**/mail/label-*')
      await page.goto('/mail')
    }
  })

  test('Comfortable has more room than Compact', async ({ visit, assert }) => {
    const user = await localUser()
    await Label.create({ userId: user.id, name: 'Garden', color: 'green' })
    const raw =
      'From: news@example.com\r\nTo: ada@example.com\r\nSubject: News\r\nMessage-ID: <1@example.com>\r\n\r\nHi'
    await storeRawMessage(user.id, raw, { folder: 'inbox', source: 'imap' })
    const page = await visit('/mail')
    await page.setViewportSize(COMPUTER)

    const measure = async (spacing: 'comfortable' | 'compact') => {
      await setSpacing(page, spacing)
      await page.getByTestId('message-row').first().waitFor()
      return [await height(page, 'folder-inbox'), await height(page, 'message-row')]
    }
    const comfortable = await measure('comfortable')
    const compact = await measure('compact')
    assert.isAbove(comfortable[0], compact[0])
    assert.isAbove(comfortable[1], compact[1])
  })
})
