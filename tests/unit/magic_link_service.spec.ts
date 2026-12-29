import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import AuthToken from '#models/auth_token'
import User from '#models/user'
import MagicLinkService from '#services/magic_link_service'
import { pluck } from '#tests/api'
import { fakeMagicLinks, overrideConfig, resetDatabase } from '#tests/helpers'

// Pulls the raw token out of a link like https://host/auth/magic/<token>.
const tokenFrom = (url: string) => new URL(url).pathname.split('/').at(-1)!

test.group('MagicLinkService', (group) => {
  let links: ReturnType<typeof fakeMagicLinks>
  group.each.setup(resetDatabase)
  group.each.setup(() => {
    links = fakeMagicLinks()
    return () => links.restore()
  })

  test('emails a link, stores only a hash of the token, and remembers login users', async ({
    assert,
  }) => {
    await MagicLinkService.send('ada@example.com', 'signup')

    const [notification] = links.sent()
    assert.equal(notification.email, 'ada@example.com')
    assert.equal(notification.purpose, 'signup')

    const token = tokenFrom(notification.url)
    const record = await AuthToken.findByOrFail('email', 'ada@example.com')
    assert.notEqual(record.tokenHash, token)
    assert.equal(record.tokenHash, MagicLinkService.hash(token))
    assert.isNull(record.userId)

    const user = await User.create({ email: 'grace@example.com' })
    await MagicLinkService.send(user.email!, 'login', user)
    assert.equal(links.sent()[1].purpose, 'login')
    const login = await AuthToken.findByOrFail('email', user.email)
    assert.equal(login.userId, user.id)
  })

  test('a token is redeemed exactly once, which lifts the cooldown', async ({ assert }) => {
    await MagicLinkService.send('ada@example.com', 'signup')
    const token = tokenFrom(links.lastUrl())

    const first = await MagicLinkService.consume(token)
    assert.equal(first?.email, 'ada@example.com')
    // Used tokens are deleted, not kept around.
    assert.isNull(await AuthToken.findBy('token_hash', MagicLinkService.hash(token)))
    assert.isNull(await MagicLinkService.consume(token))

    assert.equal(await MagicLinkService.resendAvailableIn('ada@example.com'), 0)
    assert.isTrue(await MagicLinkService.send('ada@example.com', 'signup'))
  })

  test('a token used twice at the same moment signs in once (L-A)', async ({ assert }) => {
    await MagicLinkService.send('ada@example.com', 'signup')
    const token = tokenFrom(links.lastUrl())

    const results = await Promise.all(
      Array.from({ length: 5 }, () => MagicLinkService.consume(token))
    )
    assert.lengthOf(
      results.filter((r) => r !== null),
      1
    )
  })

  test('an expired token is rejected and pruned', async ({ assert }) => {
    await MagicLinkService.send('ada@example.com', 'signup')
    const token = tokenFrom(links.lastUrl())
    await MagicLinkService.send('grace@example.com', 'signup')

    // Move the expiration into the past instead of waiting 15 minutes.
    const expired = await AuthToken.findByOrFail('email', 'ada@example.com')
    expired.expiresAt = DateTime.now().minus({ minutes: 1 })
    await expired.save()

    assert.isNull(await MagicLinkService.consume(token))
    assert.equal(await MagicLinkService.pruneExpired(), 1)
    const remaining = await AuthToken.all()
    assert.deepEqual(pluck(remaining, 'email'), ['grace@example.com'])
  })

  test('one link per email per cooldown; the next one replaces it', async ({ assert, cleanup }) => {
    cleanup(overrideConfig('chatter.auth.magicLinkCooldown', '1m'))

    assert.isTrue(await MagicLinkService.send('ada@example.com', 'signup'))
    const oldToken = tokenFrom(links.lastUrl())

    // Asking again right away sends nothing, and the first link keeps working.
    assert.isFalse(await MagicLinkService.send('ada@example.com', 'signup'))
    assert.isFalse(await MagicLinkService.send('ADA@example.com ', 'signup'))
    assert.lengthOf(links.sent(), 1)
    assert.isNotNull(await MagicLinkService.find(oldToken))

    const wait = await MagicLinkService.resendAvailableIn('ada@example.com')
    assert.isAbove(wait, 0)
    assert.isAtMost(wait, 60)

    // Other addresses have their own cooldown.
    assert.isTrue(await MagicLinkService.send('grace@example.com', 'signup'))
    assert.equal(await MagicLinkService.resendAvailableIn('nobody@example.com'), 0)

    // A minute passes: the limit's row expires, and a new link replaces the old one.
    await db.from('rate_limits').decrement('expire', 61_000)
    assert.isTrue(await MagicLinkService.send('ada@example.com', 'signup'))
    const newToken = tokenFrom(links.lastUrl())
    assert.lengthOf(links.sent(), 3)
    assert.isNull(await MagicLinkService.consume(oldToken))
    assert.isNotNull(await MagicLinkService.consume(newToken))
  })
})
