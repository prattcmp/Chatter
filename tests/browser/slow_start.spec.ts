import { test } from '@japa/runner'
import type { Page } from 'playwright'
import User from '#models/user'
import { givePassword, withSignIn } from '#tests/helpers'
import { signIn } from './helpers.js'

/**
 * Holds every request for the server's JSON (the app state and each page's
 * data) until `release` is called, like a connection that's there but
 * doesn't get anything through. The app's own files still load. Returns the
 * release.
 */
async function stallServer(page: Page) {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/*', async (route) => {
    const accept = route.request().headers()['accept'] ?? ''
    if (!accept.includes('application/json')) return route.continue()
    await held
    // The app may have given up on it in the meantime.
    await route.continue().catch(() => undefined)
  })
  return release
}

/**
 * A poor connection when the app opens: the first page mustn't stay blank
 * while it waits on the server (no `offline` event comes, the requests just
 * hang). It opens from this device's copy within seconds, and loads for
 * real once the server answers.
 */
test.group('Browser: slow start', (group) => {
  withSignIn(group)

  test('opens from the saved copy, then loads for real', async ({ visit }) => {
    await givePassword(await User.create({ email: 'ada@example.com', fullName: 'Ada' }))
    const page = await visit('/login')
    await signIn(page)
    // The app keeps copies of Settings in the background once it's up.
    await page.waitForFunction(() => !!localStorage.getItem('chatter.page:/settings/security'))

    // Requests wait 30 seconds before they count as unreachable, and the
    // first page waited on two of them: well past a step's limit here.
    const release = await stallServer(page)
    await page.reload()
    await page.getByTestId('sidebar-show').waitFor({ state: 'attached' })

    await page.goto('/settings/security')
    await page.getByTestId('settings-offline').waitFor()
    await page.getByText('ada@example.com').first().waitFor()

    // The server gets through: the page loads for real and the note goes.
    release()
    await page.getByTestId('settings-offline').waitFor({ state: 'detached' })
    await page.unroute('**/*')
  })
})
