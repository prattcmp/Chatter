import { test } from '@japa/runner'
import type { Page } from 'playwright'

/**
 * public/mail-signed-in.js, where Google and Microsoft come back to on the
 * website. A whole tab that went there (its window was blocked) goes back to
 * where it was, with the answer kept in its own storage
 * (frontend/mail/lib/website_mail.ts). Any other answer is for a window.
 */
const AWAY = 'chatter:mail-sign-in'

// Runs in the page (inside evaluate), where it exists; the tests' types have no DOM.
declare const sessionStorage: {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** A page of the site that doesn't start the app, so its storage is the site's. */
const QUIET = '/site.webmanifest'

async function away(page: Page, state: string, back: string) {
  await page.evaluate(([key, value]) => sessionStorage.setItem(key, value), [
    AWAY,
    JSON.stringify({ state, back, provider: 'google', at: Date.now() }),
  ] as const)
}

const kept = async (page: Page) =>
  JSON.parse((await page.evaluate((key) => sessionStorage.getItem(key), AWAY)) ?? 'null') as {
    answer?: string
  } | null

const comeBack = (page: Page, answer: string) =>
  page.goto(new URL(`/mail-signed-in.html#${answer}`, page.url()).href)

test.group('Browser: back from a provider’s sign-in page', () => {
  test('the tab goes back to where it was, with the answer; the address loses it', async ({
    visit,
    assert,
  }) => {
    const page = await visit(QUIET)
    await away(page, 'abc', `${QUIET}?back=1`)
    await comeBack(page, 'state=abc&access_token=t0ken&expires_in=3599')
    await page.waitForURL((url) => url.search === '?back=1')
    const after = await kept(page)
    assert.equal(after?.answer, 'state=abc&access_token=t0ken&expires_in=3599')
    assert.notInclude(page.url(), 't0ken')
  })

  test('another sign-in’s answer, or a way back to another site, stays put', async ({
    visit,
    assert,
  }) => {
    const page = await visit(QUIET)
    await away(page, 'abc', `${QUIET}?back=1`)
    await comeBack(page, 'state=other&access_token=t0ken')
    assert.equal(new URL(page.url()).pathname, '/mail-signed-in.html')
    assert.notProperty(await kept(page), 'answer')

    for (const back of ['//example.com/', '/\\example.com/', 'https://example.com/']) {
      await page.goto(new URL(QUIET, page.url()).href)
      await away(page, 'abc', back)
      await comeBack(page, 'state=abc&access_token=t0ken')
      assert.equal(new URL(page.url()).pathname, '/mail-signed-in.html', back)
      assert.notProperty(await kept(page), 'answer', back)
    }
  })
})
