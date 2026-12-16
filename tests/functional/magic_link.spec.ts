import { test } from '@japa/runner'
import User from '#models/user'
import MagicLinkService from '#services/magic_link_service'
import {
  assertRedirect,
  fakeMagicLinks,
  overrideConfig,
  redeemMagicLink,
  resetDatabase,
} from '#tests/helpers'

/**
 * Clicking an emailed link: signup confirmation and passwordless login.
 */
test.group('Magic links', (group) => {
  let links: ReturnType<typeof fakeMagicLinks>
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => {
    links = fakeMagicLinks()
    return () => links.restore()
  })

  test('a signup link shows Continue, needs CSRF, works once and verifies the account', async ({
    client,
    assert,
  }) => {
    await MagicLinkService.send('ada@example.com', 'signup')
    const path = links.lastPath()

    // Email scanners open links (GET); that must neither sign in nor use the token.
    for (let i = 0; i < 2; i++) {
      const opened = await client.get(path).accept('json')
      opened.assertBodyContains({ email: 'ada@example.com' })
      assert.notExists(opened.session('auth_web'))
    }

    // A post from another site has no CSRF token, so it can't sign anyone in.
    const forged = await client.post(path).redirects(0)
    assert.notExists(forged.session('auth_web'))
    assert.lengthOf(await User.all(), 0)

    const redeemed = await redeemMagicLink(client, path)
    assertRedirect(redeemed, '/start')
    assert.exists(redeemed.session('auth_web'))
    const user = await User.findByOrFail('email', 'ada@example.com')
    assert.isNotNull(user.emailVerifiedAt)
    assert.isFalse(user.hasPassword)

    const reused = await redeemMagicLink(client, path)
    assertRedirect(reused, '/login')
    reused.assertFlashMessage('error')

    const unknown = await client.get('/auth/magic/not-a-real-token').redirects(0)
    assertRedirect(unknown, '/login')
    unknown.assertFlashMessage('error')
  })

  test('a login link signs in, verifies the email, stays on-site, asks for a missing name', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    // A stored destination must be a same-site path.
    await MagicLinkService.send(ada.email!, 'login', ada, { redirectTo: '//evil.example' })

    const response = await redeemMagicLink(client, links.lastPath())
    assertRedirect(response, '/chats')
    assert.exists(response.session('auth_web'))
    await ada.refresh()
    assert.isNotNull(ada.emailVerifiedAt)

    // For example, the signup was abandoned before saving the name.
    const unnamed = await User.create({ email: 'grace@example.com' })
    await MagicLinkService.send(unnamed.email!, 'login', unnamed)
    assertRedirect(await redeemMagicLink(client, links.lastPath()), '/start')
  })

  test("signing in says when another account took this one's phone notifications (L-H)", async ({
    client,
    assert,
  }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const other = await User.create({ email: 'grace@example.com', fullName: 'Grace' })
    const register = async (as: User) => {
      const response = await client
        .post('/push/registration')
        .loginAs(as)
        .json({ token: 'a'.repeat(64) })
        .withCsrfToken()
      response.assertStatus(204)
    }
    await register(user)
    await register(other)
    await user.refresh()
    await other.refresh()
    assert.isNotNull(user.pushTakenAt)
    assert.isNull(other.pushTakenAt)

    await MagicLinkService.send(user.email!, 'login', user)
    const response = await redeemMagicLink(client, links.lastPath())
    assertRedirect(response, '/chats')
    response.assertFlashMessage('success')
    await user.refresh()
    assert.isNull(user.pushTakenAt)
  })

  test('a link signs in by itself only where it was asked for, and returns to the page', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    // Signed out, opening a protected page sends them to /login...
    const bounced = await client.get('/settings/security?tab=2fa').redirects(0)
    assertRedirect(bounced, '/login')

    // ...and asking for a link from there remembers it.
    const asked = await client
      .post('/login')
      .form({ email: 'ada@example.com' })
      .withSession(bounced.session())
      .withCsrfToken()
      .redirects(0)
    const path = links.lastPath()

    // The browser that asked goes straight in.
    const here = await client.get(path).withSession(asked.session()).accept('json')
    here.assertBodyContains({ email: 'ada@example.com', autoSubmit: true })

    // Anywhere else (for example, a link someone asked for and sent on) asks first.
    const elsewhere = await client.get(path).accept('json')
    elsewhere.assertBodyContains({ email: 'ada@example.com', autoSubmit: false })

    // A fresh client: the link also works in another browser, query string included.
    const response = await redeemMagicLink(client, path)
    assertRedirect(response, '/settings/security')
    assert.equal(response.header('location'), '/settings/security?tab=2fa')

    // A link for another account asks before switching accounts.
    const eve = await User.create({ email: 'eve@example.com', fullName: 'Eve' })
    await MagicLinkService.send(eve.email!, 'login', eve)
    const opened = await client.get(links.lastPath()).loginAs(ada).accept('json')
    opened.assertBodyContains({
      email: 'eve@example.com',
      autoSubmit: false,
      signedInAs: 'ada@example.com',
    })
  })
})
