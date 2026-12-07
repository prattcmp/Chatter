import type { Page } from 'playwright'

/**
 * Browser tests find elements by what the backend defines (form field names
 * and route URLs), never by visible text or layout, so the UI can be
 * reworded and restyled freely without breaking them.
 */

/** Fills the input with the given form field `name`. */
export function fill(page: Page, name: string, value: string) {
  return page.locator(`[name="${name}"]`).fill(value)
}

/** Submits the form that posts to `path` (for example "/start"). */
export function submit(page: Page, path: string) {
  return page.locator(`form[action$="${path}"] [type="submit"]`).click()
}

/** Logs out from the account menu (the form is always there, but inside the menu). */
export async function logOut(page: Page) {
  await page.locator('button[aria-controls="account-menu"]').click()
  await submit(page, '/logout')
}

/** The form that posts to `path`, to check whether it is offered at all. */
export function form(page: Page, path: string) {
  return page.locator(`form[action$="${path}"]`)
}

/** Clicks the link pointing at `path` (for example "/login/password"). */
export function follow(page: Page, path: string) {
  return page.locator(`a[href$="${path}"]`).first().click()
}

/**
 * Opens an emailed magic link and waits for the page to sign in by itself
 * and move on (no click needed).
 */
export async function confirmMagicLink(page: Page, url: string) {
  await page.goto(url)
  await page.waitForURL((next) => !next.pathname.startsWith('/auth/magic/'))
}
