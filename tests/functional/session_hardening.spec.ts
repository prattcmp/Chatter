import { test } from '@japa/runner'
import { PERMISSIONS_POLICY } from '#middleware/security_headers_middleware'
import User from '#models/user'
import AuthToken from '#models/auth_token'
import MagicLinkService from '#services/magic_link_service'
import {
  changePasswordRequest,
  fakeMagicLinks,
  overrideConfig,
  passwordIs,
  recentlyConfirmed,
  resetDatabase,
} from '#tests/helpers'

// The copied-cookie logout check is a browser test (tests/browser/sessions.spec.ts):
// the API client's session plugin replaces the session cookie on every request.
test.group('Session hardening', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('a first password works, and cancels sign-in links still in the inbox', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await MagicLinkService.send(user.email!, 'login', user)
    assert.lengthOf(await AuthToken.all(), 1)

    const request = await changePasswordRequest(user.email!, null, 'new-password')
    await client
      .post('/settings/security/password')
      .loginAs(user)
      .withSession(recentlyConfirmed(request.session))
      .json(request.body)
      .withCsrfToken()
      .redirects(0)

    assert.isTrue(await passwordIs(user, 'new-password'))
    assert.lengthOf(await AuthToken.all(), 0)
  })

  test('pages carry a strict CSP, and every response turns off unused features', async ({
    client,
    assert,
  }) => {
    const page = await client.get('/login')
    const csp = page.header('content-security-policy') ?? ''
    assert.include(csp, "default-src 'self'")
    assert.include(csp, "object-src 'none'")
    // Nobody can frame the app (clickjacking).
    assert.include(csp, "frame-ancestors 'none'")
    // Scripts only from this origin or with this response's nonce.
    assert.match(csp, /script-src 'self' 'nonce-[^']+'/)

    for (const response of [
      page,
      await client.get('/login').header('accept', 'application/json'),
      await client.post('/m/nothing-here').json({}),
    ]) {
      assert.equal(response.header('permissions-policy'), PERMISSIONS_POLICY)
      assert.equal(response.header('x-content-type-options'), 'nosniff')
      assert.oneOf(response.header('referrer-policy'), ['same-origin', 'no-referrer'])
    }
  })
})
