import { test } from '@japa/runner'
import { assertRedirect, fakeMagicLinks, overrideConfig, resetDatabase } from '#tests/helpers'

test.group('Magic link throttle', (group) => {
  // Truncating also clears the rate_limits table between tests.
  group.each.setup(resetDatabase)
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
      .accept('json')
    page.assertStatus(200)
    assert.isAbove(page.body().resendIn as number, 0)
  })

  test('from the app, hitting the limit says how long to wait', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    const request = () =>
      client.post('/login').form({ email: 'ada@example.com' }).accept('json').withCsrfToken()

    for (let i = 0; i < 5; i++) await request()
    const blocked = await request()

    blocked.assertStatus(429)
    assert.isAbove(Number(blocked.header('retry-after')), 0)
    assert.match(
      String(blocked.body().flash.error),
      /^Too many attempts\. Try again in \d+ (seconds|minutes?)\.$/
    )
  })

  test('password guesses at one account are capped across all IPs', async ({ client }) => {
    // Each guess comes from a different address, so the per-IP limit never kicks in.
    const guess = (i: number) =>
      client
        .post('/login/password')
        .header('x-forwarded-for', `203.0.113.${i}`)
        .withSession({ 'auth.email': 'ada@example.com' })
        .json({})
        .accept('json')
        .withCsrfToken()

    for (let i = 1; i <= 30; i++) {
      const allowed = await guess(i)
      if (allowed.status() === 429) throw new Error(`Guess ${i} was blocked too early`)
    }
    const blocked = await guess(31)
    blocked.assertStatus(429)

    // Another account isn't held up.
    const other = await client
      .post('/login/password')
      .header('x-forwarded-for', '203.0.113.99')
      .withSession({ 'auth.email': 'grace@example.com' })
      .json({})
      .accept('json')
      .withCsrfToken()
    if (other.status() === 429) throw new Error('Another account was blocked')
  })
})
