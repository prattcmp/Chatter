import { test } from '@japa/runner'
import { assertRedirect, fakeMagicLinks, overrideConfig, resetDatabase } from '#tests/helpers'

test.group('Magic link throttle', (group) => {
  let links: ReturnType<typeof fakeMagicLinks>
  // Truncating also clears the rate_limits table between tests.
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => {
    links = fakeMagicLinks()
    return () => links.restore()
  })

  test('allows 5 link requests per email, then 429 with how long to wait', async ({
    client,
    assert,
  }) => {
    const request = (email: string) =>
      client.post('/login').form({ email }).withCsrfToken().redirects(0)

    // Resending within the cooldown sends nothing but still shows "check your inbox".
    for (let i = 0; i < 5; i++) {
      assertRedirect(await request('ada@example.com'), '/auth/check-email')
    }
    assert.lengthOf(links.sent(), 1)

    // The page gets the time left, so the button can count down.
    const page = await client
      .get('/auth/check-email')
      .withSession({ 'auth.email': 'ada@example.com' })
      .accept('json')
    page.assertStatus(200)
    assert.isAbove(page.body().resendIn as number, 0)

    const blocked = await request('ada@example.com')
    blocked.assertStatus(429)

    // From the app, hitting the limit says how long to wait.
    const fromApp = await client
      .post('/login')
      .form({ email: 'ada@example.com' })
      .accept('json')
      .withCsrfToken()
    fromApp.assertStatus(429)
    assert.isAbove(Number(fromApp.header('retry-after')), 0)
    assert.match(
      String(fromApp.body().flash.error),
      /^Too many attempts\. Try again in \d+ (seconds|minutes?)\.$/
    )

    // The limit is per email, so other addresses aren't blocked.
    const other = await request('grace@example.com')
    other.assertStatus(302)
  })

  test('allows 20 link requests per hour from one IP, across all emails', async ({ client }) => {
    // A different email each time, so only the per-IP cap can stop it.
    const request = (i: number) =>
      client
        .post('/login')
        .form({ email: `person${i}@example.com` })
        .withCsrfToken()
        .redirects(0)

    for (let i = 0; i < 20; i++) {
      const allowed = await request(i)
      allowed.assertStatus(302)
    }
    const blocked = await request(20)
    blocked.assertStatus(429)
  })

  test('password guesses at one account are capped across all IPs', async ({ client }) => {
    // Each guess comes from a different address, so the per-IP limit never kicks in.
    const guess = (i: number, email = 'ada@example.com') =>
      client
        .post('/login/password')
        .header('x-forwarded-for', `203.0.113.${i}`)
        .withSession({ 'auth.email': email })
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
    const other = await guess(99, 'grace@example.com')
    if (other.status() === 429) throw new Error('Another account was blocked')
  })
})
