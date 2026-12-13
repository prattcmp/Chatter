import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import AuthToken from '#models/auth_token'
import User from '#models/user'
import MagicLinkService from '#services/magic_link_service'
import { fakeMagicLinks, overrideConfig, resetDatabase } from '#tests/helpers'

// Pulls the raw token out of a link like https://host/auth/magic/<token>.
const tokenFrom = (url: string) => new URL(url).pathname.split('/').at(-1)!

test.group('MagicLinkService', (group) => {
  group.each.setup(resetDatabase)

  test('emails a link and stores only a hash of the token', async ({ assert, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    await MagicLinkService.send('ada@example.com', 'signup')

    const [notification] = links.sent()
    assert.equal(notification.email, 'ada@example.com')
    assert.equal(notification.purpose, 'signup')

    const token = tokenFrom(notification.url)
    const record = await AuthToken.findByOrFail('email', 'ada@example.com')
    assert.notEqual(record.tokenHash, token)
    assert.equal(record.tokenHash, MagicLinkService.hash(token))
  })

  test('remembers the user for login links', async ({ assert, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    const user = await User.create({ email: 'ada@example.com' })

    await MagicLinkService.send(user.email!, 'login', user)

    assert.equal(links.sent()[0].purpose, 'login')
    const record = await AuthToken.findByOrFail('email', user.email)
    assert.equal(record.userId, user.id)
  })

  test('a token can be redeemed exactly once', async ({ assert, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    await MagicLinkService.send('ada@example.com', 'signup')
    const token = tokenFrom(links.lastUrl())

    const first = await MagicLinkService.consume(token)
    assert.equal(first?.email, 'ada@example.com')
    // Used tokens are deleted, not kept around.
    assert.isNull(await AuthToken.findBy('token_hash', MagicLinkService.hash(token)))

    assert.isNull(await MagicLinkService.consume(token))
  })

  test('an expired token is rejected', async ({ assert, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    await MagicLinkService.send('ada@example.com', 'signup')
    const token = tokenFrom(links.lastUrl())

    // Move the expiration into the past instead of waiting 15 minutes.
    const record = await AuthToken.findByOrFail('email', 'ada@example.com')
    record.expiresAt = DateTime.now().minus({ minutes: 1 })
    await record.save()

    assert.isNull(await MagicLinkService.consume(token))
  })

  test('requesting a new link invalidates the previous one', async ({ assert, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    await MagicLinkService.send('ada@example.com', 'signup')
    const oldToken = tokenFrom(links.lastUrl())
    await MagicLinkService.clearCooldown('ada@example.com')
    await MagicLinkService.send('ada@example.com', 'signup')
    const newToken = tokenFrom(links.lastUrl())

    assert.isNull(await MagicLinkService.consume(oldToken))
    assert.isNotNull(await MagicLinkService.consume(newToken))
  })

  test('looking a token up does not use it', async ({ assert, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    await MagicLinkService.send('ada@example.com', 'signup')
    const token = tokenFrom(links.lastUrl())

    // The "Continue" page looks the token up; only the button uses it.
    assert.isNotNull(await MagicLinkService.find(token))
    assert.isNotNull(await MagicLinkService.find(token))
    assert.isNotNull(await MagicLinkService.consume(token))
  })

  test('expired tokens are pruned', async ({ assert, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    await MagicLinkService.send('ada@example.com', 'signup')
    await MagicLinkService.send('grace@example.com', 'signup')
    const expired = await AuthToken.findByOrFail('email', 'ada@example.com')
    expired.expiresAt = DateTime.now().minus({ minutes: 1 })
    await expired.save()

    assert.equal(await MagicLinkService.pruneExpired(), 1)
    const remaining = await AuthToken.all()
    assert.deepEqual(
      remaining.map((t) => t.email),
      ['grace@example.com']
    )
  })

  test('an unknown token is rejected', async ({ assert }) => {
    assert.isNull(await MagicLinkService.consume('not-a-real-token'))
  })

  test('sends at most one link per email per cooldown', async ({ assert, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    assert.isTrue(await MagicLinkService.send('ada@example.com', 'signup'))
    const firstToken = tokenFrom(links.lastUrl())

    // Asking again right away sends nothing, and the first link keeps working.
    assert.isFalse(await MagicLinkService.send('ada@example.com', 'signup'))
    assert.isFalse(await MagicLinkService.send('ADA@example.com ', 'signup'))
    assert.lengthOf(links.sent(), 1)
    assert.isNotNull(await MagicLinkService.find(firstToken))

    const wait = await MagicLinkService.resendAvailableIn('ada@example.com')
    assert.isAbove(wait, 0)
    assert.isAtMost(wait, 60)

    // Other addresses have their own cooldown.
    assert.isTrue(await MagicLinkService.send('grace@example.com', 'signup'))
    assert.equal(await MagicLinkService.resendAvailableIn('nobody@example.com'), 0)
  })

  test('a link can be sent again once the cooldown is over', async ({ assert, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    cleanup(overrideConfig('chatter.auth.magicLinkCooldown', '1m'))

    assert.isTrue(await MagicLinkService.send('ada@example.com', 'signup'))
    assert.isFalse(await MagicLinkService.send('ada@example.com', 'signup'))
    // A minute passes: the limit's row expires.
    await db.from('rate_limits').decrement('expire', 61_000)
    assert.isTrue(await MagicLinkService.send('ada@example.com', 'signup'))
    assert.lengthOf(links.sent(), 2)
  })

  test('using a link lifts the cooldown, so a new one can be sent', async ({ assert, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    await MagicLinkService.send('ada@example.com', 'signup')
    assert.isNotNull(await MagicLinkService.consume(tokenFrom(links.lastUrl())))

    assert.equal(await MagicLinkService.resendAvailableIn('ada@example.com'), 0)
    assert.isTrue(await MagicLinkService.send('ada@example.com', 'signup'))
  })
})
