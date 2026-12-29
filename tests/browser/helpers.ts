import type { Group } from '@japa/runner/core'
import type { BrowserContext, Page } from 'playwright'
import env from '#start/env'
import User from '#models/user'
import { TEST_PASSWORD, givePassword } from '#tests/helpers'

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

/**
 * Opens `path`, and waits until the app has fetched its copies of Settings, as
 * it does behind each start. Logging out before that, one could still come
 * after it, and count as the page to come back to at the next sign-in.
 */
export async function openAndSettle(page: Page, path: string) {
  const last = page.waitForResponse('**/settings/appearance')
  await page.goto(path)
  await last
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

/* ------------------------------- Signing in ------------------------------- */

/** To the step of sign-in where the password goes. */
export async function toPasswordStep(page: Page, email = 'ada@example.com') {
  if (!page.url().includes('/login')) await page.goto('/login?method=email')
  await fill(page, 'email', email)
  await submit(page, '/login')
  // Every email lands on "check your inbox", which offers the password instead.
  await page.waitForURL('**/auth/check-email')
  await follow(page, '/login/password')
  await page.waitForURL('**/login/password')
}

export async function signIn(page: Page, email = 'ada@example.com', next = '**/chats') {
  await toPasswordStep(page, email)
  await fill(page, 'password', TEST_PASSWORD)
  await submit(page, '/login/password')
  await page.waitForURL(next)
}

/** Signs in with an emailed link (no password typed, so none to reuse). */
export async function signInWithLink(
  page: Page,
  links: { lastUrl(): string },
  { email = 'ada@example.com', next = '**/chats' } = {}
) {
  if (!page.url().includes('/login')) await page.goto('/login')
  await fill(page, 'email', email)
  await submit(page, '/login')
  await page.waitForURL('**/auth/check-email')
  await confirmMagicLink(page, links.lastUrl())
  await page.waitForURL(next)
}

/* ---------------------------------- Chat ---------------------------------- */

type Browser = { newContext: (options?: object) => Promise<BrowserContext> }
const contexts: BrowserContext[] = []

/** Another browser (separate cookies and IndexedDB), closed by `closeBrowsers`. */
export async function newBrowser(browser: Browser, options: object = {}) {
  const context = await browser.newContext({ baseURL: env.get('APP_URL'), ...options })
  contexts.push(context)
  return context
}

/** Also after a failure: an open page's live connection keeps the server up. */
export function closeBrowsers(group: Group) {
  group.each.teardown(async () => {
    for (const context of contexts.splice(0)) await context.close()
  })
}

/** Everything is there: the keys are unlocked, and there's a box to write in. */
export const unlocked = (page: Page) => page.locator('[name="message"]').waitFor()

/**
 * Turns on encryption with a password, right after signing in. Someone who
 * signed in with theirs has nothing to type; others choose it here (`password`).
 * Returns the recovery key.
 */
export async function setUpEncryption(page: Page, password?: string) {
  await page.getByTestId('e2ee-start').click()
  await page.getByTestId('e2ee-use-password').click()
  if (password) {
    await fill(page, 'e2eeNewPassword', password)
    await fill(page, 'e2eeNewPasswordAgain', password)
  }
  await page.getByTestId('e2ee-choose-password-setup').click()
  return saveRecoveryKey(page)
}

/** Saves the recovery key shown after choosing how to protect the keys. */
export async function saveRecoveryKey(page: Page) {
  const recoveryKey = (await page.getByTestId('recovery-key').textContent())!.trim()
  await page.getByTestId('e2ee-recovery-saved').click()
  await unlocked(page)
  return recoveryKey
}

/** Starts a chat with `to` from the "To:" box. */
export async function addRecipient(page: Page, to: string) {
  await page.locator('[name="recipient"]').fill(to)
  await page.locator('[name="recipient"]').press('Enter')
}

export const message = (page: Page, text: string) =>
  page.getByTestId('message').filter({ hasText: text })

export async function sendMessage(page: Page, text: string) {
  await page.locator('[name="message"]').fill(text)
  await page.locator('[name="message"]').press('Enter')
}

/** The open chat's address. A reload is needed to open it with goto(). */
export function chatPathOf(page: Page) {
  const url = new URL(page.url())
  return `${url.pathname}${url.hash}`
}

/** Someone with a password, in their own browser, signed in with encryption set up. */
export async function person(
  browser: Browser,
  name: string,
  { clock = false, ...options }: { clock?: boolean; [option: string]: unknown } = {}
) {
  const email = `${name.split(' ')[0].toLowerCase()}@example.com`
  await givePassword(await User.create({ email, fullName: name }))
  const context = await newBrowser(browser, options)
  const page = await context.newPage()
  if (clock) await page.clock.install()
  await signIn(page, email)
  const recoveryKey = await setUpEncryption(page)
  return { context, page, recoveryKey }
}

/** A platform authenticator (like Touch ID) that supports the PRF extension. */
export async function addPasskeyAuthenticator(
  context: BrowserContext,
  page: Page,
  { prf = true } = {}
) {
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: prf,
      automaticPresenceSimulation: true,
    },
  })
}
