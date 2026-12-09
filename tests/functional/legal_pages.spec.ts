import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import { overrideConfig } from '#tests/helpers'

const PAGES = ['terms', 'privacy'] as const
const fixture = (page: string) => `tests/fixtures/legal/${page}.html`

/**
 * /terms and /privacy serve the operator's own HTML files, which aren't in
 * git. These tests point the config at placeholder fixtures, or at nothing.
 */
test.group('Legal pages (files present)', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => overrideConfig('chatter.legal.terms', fixture('terms')))
  group.each.setup(() => overrideConfig('chatter.legal.privacy', fixture('privacy')))

  for (const page of PAGES) {
    test(`/${page} sends the file as-is to signed-out visitors`, async ({ client, assert }) => {
      const response = await client.get(`/${page}`).redirects(0)

      response.assertStatus(200)
      assert.include(response.header('content-type'), 'text/html')
      assert.equal(response.text(), readFileSync(fixture(page), 'utf8'))
    })

    test(`/${page} shows to signed-in users`, async ({ client }) => {
      const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
      const response = await client.get(`/${page}`).loginAs(user).redirects(0)
      response.assertStatus(200)
    })

    test(`/${page} allows inline styles but no scripts`, async ({ client, assert }) => {
      const response = await client.get(`/${page}`)
      const policy = response.header('content-security-policy')

      assert.include(policy, "default-src 'none'")
      assert.include(policy, "style-src 'unsafe-inline'")
      assert.notInclude(policy, 'script-src')
    })
  }

  test('pages are told both exist, to link to them', async ({ client }) => {
    const response = await client.get('/login').withInertia()
    response.assertInertiaPropsContains({ legal: { terms: true, privacy: true } })
  })
})

test.group('Legal pages (no files)', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => overrideConfig('chatter.legal.terms', 'tests/fixtures/legal/missing.html'))
  group.each.setup(() =>
    overrideConfig('chatter.legal.privacy', 'tests/fixtures/legal/missing.html')
  )

  for (const page of PAGES) {
    test(`/${page} is not found`, async ({ client }) => {
      const response = await client.get(`/${page}`).redirects(0)
      response.assertStatus(404)
    })
  }

  test('pages are told neither exists, so no links show', async ({ client }) => {
    const response = await client.get('/login').withInertia()
    response.assertInertiaPropsContains({ legal: { terms: false, privacy: false } })
  })
})
