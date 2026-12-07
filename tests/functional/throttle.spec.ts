import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { assertRedirect, fakeMagicLinks, overrideConfig } from '#tests/helpers'

test.group('Magic link throttle', (group) => {
  // Truncating also clears the rate_limits table between tests.
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('allows 5 link requests per email, then responds 429', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    const request = (email: string) =>
      client.post('/login').form({ email }).withCsrfToken().redirects(0)

    for (let i = 0; i < 5; i++) {
      const allowed = await request('ada@example.com')
      allowed.assertStatus(302)
    }
    const blocked = await request('ada@example.com')
    blocked.assertStatus(429)
    // Only the first got an email: the rest fell inside the per-email cooldown.
    assert.lengthOf(links.sent(), 1)

    // The limit is per email, so other addresses aren't blocked.
    const other = await request('grace@example.com')
    other.assertStatus(302)
  })

  test('resending within the cooldown sends nothing but still shows "check your inbox"', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    for (let i = 0; i < 2; i++) {
      const response = await client
        .post('/login')
        .form({ email: 'ada@example.com' })
        .withCsrfToken()
        .redirects(0)
      assertRedirect(response, '/auth/check-email')
    }
    assert.lengthOf(links.sent(), 1)

    // The page gets the time left, so the button can count down.
    const page = await client
      .get('/auth/check-email')
      .withSession({ 'auth.email': 'ada@example.com' })
      .withInertia()
    page.assertStatus(200)
    assert.isAbove(page.inertiaProps.resendIn as number, 0)
  })

  test('from the app, hitting the limit returns to the page with a message', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    const request = () =>
      client
        .post('/login')
        .form({ email: 'ada@example.com' })
        .header('x-inertia', 'true')
        .header('referer', '/auth/check-email')
        .withCsrfToken()
        .redirects(0)

    for (let i = 0; i < 5; i++) await request()
    const blocked = await request()

    assertRedirect(blocked, '/auth/check-email')
    assert.match(
      String(blocked.flashMessages().error),
      /^Too many attempts\. Try again in \d+ (seconds|minutes?)\.$/
    )
  })
})
