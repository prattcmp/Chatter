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
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('a signup link creates a verified account and asks for the name', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await MagicLinkService.send('ada@example.com', 'signup')

    const response = await redeemMagicLink(client, links.lastPath())

    assertRedirect(response, '/start')
    assert.exists(response.session('auth_web'))
    const user = await User.findByOrFail('email', 'ada@example.com')
    assert.isNotNull(user.emailVerifiedAt)
    assert.isFalse(user.hasPassword)
  })

  test('a login link signs in and verifies the email', async ({ client, assert, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await MagicLinkService.send(user.email!, 'login', user)

    const response = await redeemMagicLink(client, links.lastPath())

    assertRedirect(response, '/chats')
    assert.exists(response.session('auth_web'))
    await user.refresh()
    assert.isNotNull(user.emailVerifiedAt)
  })

  test("signing in says when another account took this one's phone notifications (L-H)", async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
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

  test('an account that never confirmed its name is asked again', async ({ client, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    // For example, the signup was abandoned before saving the name.
    const user = await User.create({ email: 'ada@example.com' })
    await MagicLinkService.send(user.email!, 'login', user)

    const response = await redeemMagicLink(client, links.lastPath())
    assertRedirect(response, '/start')
  })

  test('a link works only once', async ({ client, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await MagicLinkService.send('ada@example.com', 'signup')

    await redeemMagicLink(client, links.lastPath())
    const reused = await redeemMagicLink(client, links.lastPath())

    assertRedirect(reused, '/login')
    reused.assertFlashMessage('error')
  })

  test('an unknown token is rejected', async ({ client }) => {
    const response = await client.get('/auth/magic/not-a-real-token').redirects(0)
    assertRedirect(response, '/login')
    response.assertFlashMessage('error')
  })

  test('opening a link only shows the Continue page; it does not use it', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await MagicLinkService.send('ada@example.com', 'signup')

    // Email scanners open links (GET); that must neither sign in nor use the token.
    for (let i = 0; i < 2; i++) {
      const opened = await client.get(links.lastPath()).accept('json')
      opened.assertBodyContains({ email: 'ada@example.com' })
      assert.notExists(opened.session('auth_web'))
    }

    const redeemed = await redeemMagicLink(client, links.lastPath())
    assertRedirect(redeemed, '/start')
  })

  test('using a link needs the CSRF token from the Continue page', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await MagicLinkService.send('ada@example.com', 'signup')

    // A post from another site has no CSRF token, so it can't sign anyone in.
    const forged = await client.post(links.lastPath()).redirects(0)
    assert.notExists(forged.session('auth_web'))
    assert.lengthOf(await User.all(), 0)
  })

  test('a link returns to the page the user was heading to', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    // Signed out, opening a protected page sends them to /login...
    const bounced = await client.get('/settings/security?tab=2fa').redirects(0)
    assertRedirect(bounced, '/login')

    // ...and asking for a link from there remembers it.
    await client
      .post('/login')
      .form({ email: 'ada@example.com' })
      .withSession(bounced.session())
      .withCsrfToken()
      .redirects(0)

    // A fresh client: the link also works when opened in another browser.
    const response = await redeemMagicLink(client, links.lastPath())
    assertRedirect(response, '/settings/security')
    // The query string comes along too.
    assert.equal(response.header('location'), '/settings/security?tab=2fa')
  })

  test('a link signs in by itself only in the browser that asked for it', async ({
    client,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    const asked = await client
      .post('/login')
      .form({ email: 'ada@example.com' })
      .withCsrfToken()
      .redirects(0)

    // The browser that asked goes straight in.
    const here = await client.get(links.lastPath()).withSession(asked.session()).accept('json')
    here.assertBodyContains({ email: 'ada@example.com', autoSubmit: true })

    // Anywhere else (for example, a link someone asked for and sent on) asks first.
    const elsewhere = await client.get(links.lastPath()).accept('json')
    elsewhere.assertBodyContains({ email: 'ada@example.com', autoSubmit: false })
  })

  test('a link for another account asks before switching accounts', async ({ client, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    const victim = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const attacker = await User.create({ email: 'eve@example.com', fullName: 'Eve' })
    await MagicLinkService.send(attacker.email!, 'login', attacker)

    const opened = await client.get(links.lastPath()).loginAs(victim).accept('json')
    opened.assertBodyContains({
      email: 'eve@example.com',
      autoSubmit: false,
      signedInAs: 'ada@example.com',
    })
  })

  test('a stored destination must be a same-site path', async ({ client, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await MagicLinkService.send(user.email!, 'login', user, { redirectTo: '//evil.example' })

    const response = await redeemMagicLink(client, links.lastPath())
    assertRedirect(response, '/chats')
  })
})
