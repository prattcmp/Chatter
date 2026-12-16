import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'
import User from '#models/user'
import { overrideConfig, resetDatabase } from '#tests/helpers'

const PAGES = ['terms', 'privacy'] as const
const fixture = (page: string) => `tests/fixtures/legal/${page}.html`

/**
 * /terms and /privacy serve the operator's own HTML files, which aren't in
 * git. These tests point the config at placeholder fixtures, or at nothing.
 */
test.group('Legal pages', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('each file is sent as-is to anyone, with inline styles but no scripts', async ({
    client,
    assert,
    cleanup,
  }) => {
    for (const page of PAGES) cleanup(overrideConfig(`chatter.legal.${page}`, fixture(page)))
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    for (const page of PAGES) {
      const response = await client.get(`/${page}`).redirects(0)
      response.assertStatus(200)
      assert.include(response.header('content-type'), 'text/html')
      assert.equal(response.text(), readFileSync(fixture(page), 'utf8'))

      const policy = response.header('content-security-policy')
      assert.include(policy, "default-src 'none'")
      assert.include(policy, "style-src 'unsafe-inline'")
      assert.notInclude(policy, 'script-src')

      const signedIn = await client.get(`/${page}`).loginAs(user).redirects(0)
      signedIn.assertStatus(200)
    }

    // Pages are told both exist, to link to them.
    const state = await client.get('/app-state').accept('json')
    state.assertBodyContains({ legal: { terms: true, privacy: true } })
  })

  test('without the files, the pages are not found and no links show', async ({
    client,
    cleanup,
  }) => {
    for (const page of PAGES) {
      cleanup(overrideConfig(`chatter.legal.${page}`, 'tests/fixtures/legal/missing.html'))
    }

    for (const page of PAGES) {
      const response = await client.get(`/${page}`).redirects(0)
      response.assertStatus(404)
    }
    const state = await client.get('/app-state').accept('json')
    state.assertBodyContains({ legal: { terms: false, privacy: false } })
  })
})
