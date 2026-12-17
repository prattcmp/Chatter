import { test } from '@japa/runner'
import type { Page } from 'playwright'
import User from '#models/user'
import DefaultUserService from '#services/default_user_service'
import { givePassword, overrideConfig, resetDatabase } from '#tests/helpers'
import { fill, follow, form, submit } from './helpers.js'

const KEY = 'app_text_size'

// Runs in the page (inside evaluate), where it exists; the tests' types have no DOM.
declare function getComputedStyle(element: unknown): {
  fontSize: string
  height: string
  fontFamily: string
}

/** A part of the header's text size panel. */
const control = (page: Page, name: string) =>
  page.getByTestId('text-size-panel').getByTestId(`text-size-${name}`)

/** The same part in Settings → Appearance. */
const inSettings = (page: Page, name: string) =>
  page.getByTestId('settings-text-size').getByTestId(`text-size-${name}`)

/** A font size in px, as drawn. */
const fontSize = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))

/** The size the panel shows, like "120%". */
async function shown(page: Page, where = control) {
  const text = await where(page, 'value').textContent()
  return text?.trim()
}

const saved = (page: Page) => page.evaluate((key) => localStorage.getItem(key), KEY)

/** Signs in as the default user (auth disabled) and opens the chats. */
async function openChats(page: Page) {
  await page.waitForURL('**/start')
  await fill(page, 'fullName', 'Ada Lovelace')
  await submit(page, '/start')
  await page.waitForURL('**/chats')
}

/** Turns auth on (Settings needs it) and adds Ada, with a password. */
async function addAda() {
  overrideConfig('chatter.auth.enabled', true)
  await givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada' }))
}

/** Signs in as Ada on /login and opens Settings → Appearance. */
async function openAppearance(page: Page) {
  await fill(page, 'email', 'ada@example.com')
  await submit(page, '/login')
  await page.waitForURL('**/auth/check-email')
  await follow(page, '/login/password')
  await page.waitForURL('**/login/password')
  await fill(page, 'password', 'secret-password')
  await submit(page, '/login/password')
  await page.waitForURL('**/chats')

  await page.locator('button[aria-controls="account-menu"]').click()
  await follow(page, '/settings/security')
  await page.waitForURL('**/settings/security')
  await follow(page, '/settings/appearance')
  await page.waitForURL('**/settings/appearance')
  return page
}

/**
 * Text size from the header: A− and A+ change every font size (not the
 * layout), it's kept on this device across reloads, and Reset goes back.
 * Runs with AUTH_ENABLED=false (the default user); Settings turns auth on.
 * Assertions are about URLs, data and styles, not UI text.
 */
test.group('Browser: text size', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', false))

  test('first run asks for a name; text grows and shrinks within limits, is kept, resets', async ({
    visit,
    assert,
  }) => {
    const page = await visit('/')
    await page.waitForURL('**/start')

    // Inputs on touch screens stay at least 16px, even at the smallest size.
    await page.evaluate((key) => localStorage.setItem(key, '80'), KEY)
    await page.reload()
    await page.waitForURL('**/start')
    // pointer-coarse only applies on touch screens, so read the rule directly.
    const input = page.locator('[name="fullName"]')
    assert.equal(
      await input.evaluate((element) => {
        element.classList.remove('pointer-coarse:text-touch')
        element.classList.add('text-touch')
        return getComputedStyle(element).fontSize
      }),
      '16px'
    )
    await page.evaluate((key) => localStorage.removeItem(key), KEY)
    await page.reload()

    // AUTH_ENABLED=false: the first run asks for a name, then opens chat.
    await openChats(page)
    const user = await DefaultUserService.find()
    assert.equal(user?.fullName, 'Ada Lovelace')
    // There is only the default user, so logging out isn't offered.
    assert.equal(await form(page, '/logout').count(), 0)

    // Normal: the body text is 15px, and nothing is saved.
    assert.equal(await fontSize(page, 'body'), 15)
    const headerHeight = await page
      .locator('header')
      .first()
      .evaluate((element) => getComputedStyle(element).height)
    assert.isNull(await saved(page))

    await page.getByTestId('text-size').click()
    await control(page, 'larger').click()
    await control(page, 'larger').click()
    assert.equal(await shown(page), '120%')
    assert.equal(await fontSize(page, 'body'), 18)
    // Tailwind's named sizes follow too (text-sm: 14px → 16.8px).
    assert.closeTo(await fontSize(page, '.text-sm'), 16.8, 0.01)
    // Only text: the header is as tall as before.
    assert.equal(
      await page
        .locator('header')
        .first()
        .evaluate((element) => getComputedStyle(element).height),
      headerHeight
    )
    assert.equal(await saved(page), '120')

    // Still 120% after a reload.
    await page.reload()
    await page.waitForURL('**/chats')
    await page.locator('[data-testid="text-size"]').waitFor()
    assert.equal(await fontSize(page, 'body'), 18)

    // Smaller, down to the smallest, where A− stops.
    await page.getByTestId('text-size').click()
    for (let i = 0; i < 4; i++) await control(page, 'smaller').click()
    assert.equal(await fontSize(page, 'body'), 12)
    assert.isTrue(await control(page, 'smaller').isDisabled())
    assert.equal(await saved(page), '80')

    // Back to normal: nothing kept.
    await control(page, 'reset').click()
    assert.equal(await fontSize(page, 'body'), 15)
    assert.isTrue(await control(page, 'reset').isDisabled())
    assert.isNull(await saved(page))

    // Larger, up to the largest, where A+ stops.
    for (let i = 0; i < 5; i++) await control(page, 'larger').click()
    assert.equal(await shown(page), '150%')
    assert.isTrue(await control(page, 'larger').isDisabled())
    assert.equal(await fontSize(page, 'body'), 22.5)
  })

  test('Settings → Appearance: text size and theme match the header; choices are kept', async ({
    visit,
    assert,
  }) => {
    await addAda()
    const page = await openAppearance(await visit('/login'))

    // Text size: Settings and the header panel move together.
    await inSettings(page, 'larger').click()
    assert.equal(await shown(page, inSettings), '110%')
    assert.equal(await fontSize(page, 'body'), 16.5)
    await page.getByTestId('text-size').click()
    assert.equal(await shown(page), '110%')
    await control(page, 'larger').click()
    assert.equal(await shown(page, inSettings), '120%')
    assert.equal(await saved(page), '120')
    await inSettings(page, 'reset').click()
    assert.equal(await shown(page), '100%')
    assert.isNull(await saved(page))

    // Theme: picking one in Settings is what the header toggle shows, and back.
    const dataTheme = () => page.locator('html').getAttribute('data-theme')
    await page.getByTestId('theme-dark').check()
    assert.equal(await dataTheme(), 'dark')
    assert.equal(await page.evaluate(() => localStorage.getItem('app_theme')), 'dark')
    assert.include(await page.getByTestId('theme-toggle').getAttribute('aria-label'), 'Theme: Dark')
    // The header toggle goes Dark → System, and the radio follows.
    await page.getByTestId('theme-toggle').click()
    assert.equal(await dataTheme(), 'system')
    assert.isTrue(await page.getByTestId('theme-system').isChecked())
    assert.isNull(await page.evaluate(() => localStorage.getItem('app_theme')))

    // Kept after a reload.
    await page.getByTestId('theme-light').check()
    await page.reload()
    await page.waitForURL('**/settings/appearance')
    assert.isTrue(await page.getByTestId('theme-light').isChecked())
    assert.equal(await dataTheme(), 'light')

    // Motion, contrast, font, spacing, clock and options. Defaults: follow
    // the device, Lato, comfortable, the language's clock.
    const html = page.locator('html')
    assert.equal(await html.getAttribute('data-motion'), 'system')
    assert.equal(await html.getAttribute('data-contrast'), 'system')
    assert.equal(await html.getAttribute('data-font'), 'lato')
    assert.equal(await html.getAttribute('data-density'), 'comfortable')
    assert.isTrue(await page.getByTestId('clock-auto').isChecked())

    await page.getByTestId('motion-reduce').check()
    await page.getByTestId('contrast-more').check()
    await page.getByTestId('font-system').check()
    await page.getByTestId('density-compact').check()
    await page.getByTestId('clock-24').check()
    await page.getByTestId('options-hide').check()

    // Kept after a reload, and drawn: no transitions, the device's font.
    await page.reload()
    await page.waitForURL('**/settings/appearance')
    assert.equal(await html.getAttribute('data-motion'), 'reduce')
    assert.equal(await html.getAttribute('data-contrast'), 'more')
    assert.equal(await html.getAttribute('data-font'), 'system')
    assert.equal(await html.getAttribute('data-density'), 'compact')
    assert.isTrue(await page.getByTestId('clock-24').isChecked())
    assert.isTrue(await page.getByTestId('motion-reduce').isChecked())
    assert.equal(await html.getAttribute('data-options'), 'hide')
    assert.isTrue(await page.getByTestId('options-hide').isChecked())
    const drawn = await page
      .locator('body')
      .evaluate((element) => getComputedStyle(element).fontFamily)
    assert.match(drawn, /^system-ui/)

    // Back to the defaults: nothing is left saved.
    await page.getByTestId('motion-reduce').uncheck()
    await page.getByTestId('contrast-more').uncheck()
    await page.getByTestId('font-lato').check()
    await page.getByTestId('density-comfortable').check()
    await page.getByTestId('clock-auto').check()
    await page.getByTestId('options-hide').uncheck()
    const left = await page.evaluate(() =>
      ['app_motion', 'app_contrast', 'app_font', 'app_density', 'app_clock', 'app_options'].filter(
        (key) => localStorage.getItem(key) !== null
      )
    )
    assert.deepEqual(left, [])
  })
})
