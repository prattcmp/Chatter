import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from '@japa/runner'
import User from '#models/user'
import MagicLinkService from '#services/magic_link_service'
import { fakeMagicLinks, overrideConfig, resetDatabase } from '#tests/helpers'
import { follow, submit } from './helpers.js'

const CHALLENGE = createHash('sha256').update('a-verifier-the-app-keeps').digest('base64url')

/**
 * A sign-in link asked for from the desktop app, opened in a real browser:
 * the page to hand it over is the server's, not one of the app's, so
 * "Continue" has to load it (it once ended on "Not found").
 */
test.group('Browser: a sign-in link from the desktop app', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('signs in the browser, without the app installed', async ({ visit, cleanup, assert }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await MagicLinkService.sendFor('ada@example.com', { appChallenge: CHALLENGE })

    const page = await visit(links.lastPath())
    await submit(page, links.lastPath())
    await page.waitForURL('**/auth/app-callback?*')
    const app = page.locator('a[href^="chatter://auth/app-callback?token="]')
    await app.waitFor()
    assert.equal(await app.count(), 1)

    // Nothing answers chatter:// here: the browser carries on, signed in.
    await follow(page, '/chats')
    await page.waitForURL('**/chats')
    await page.locator('button[aria-controls="account-menu"]').waitFor()
  })

  test('hands the sign-in to the app listening for it', async ({ visit, cleanup, assert }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    const heard: string[] = []
    const app = createServer((request, response) => {
      heard.push(request.url ?? '')
      response.end('Back in Chatter')
    })
    await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve))
    cleanup(() => void app.close())
    const appHandback = (app.address() as AddressInfo).port

    await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await MagicLinkService.sendFor('ada@example.com', { appChallenge: CHALLENGE, appHandback })

    const page = await visit(links.lastPath())
    const site = new URL(page.url()).origin
    await submit(page, links.lastPath())
    await page.waitForURL(`http://127.0.0.1:${appHandback}/handback?*`)
    assert.match(heard[0], /^\/handback\?token=[\w-]{43}$/)

    // This browser is signed in too.
    await page.goto(`${site}/chats`)
    await page.locator('button[aria-controls="account-menu"]').waitFor()
  })
})
