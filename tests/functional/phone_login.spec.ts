import { test } from '@japa/runner'
import User from '#models/user'
import SmsService from '#services/sms_service'
import { signChallenge } from '#shared/e2ee/password'
import { DateTime } from 'luxon'
import {
  assertRedirect,
  challenge,
  enableTwoFactor,
  fakeMagicLinks,
  redeemMagicLink,
  givePassword,
  overrideConfig,
  passwordKeys,
  recentlyConfirmed,
  resetDatabase,
} from '#tests/helpers'

/**
 * Signing in or up with a phone number (/login on phones): a texted code
 * signs in to the account with that number, or makes a phone-only one.
 */

const PHONE = '+14155550123'
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'
const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15'

function fakeSms(cleanup: (fn: () => void) => void) {
  const sms = SmsService.fake()
  cleanup(sms.restore)
  return sms.sent
}

const codeIn = (sent: { body: string }[]) => /\b(\d{6})\b/.exec(sent.at(-1)!.body)![1]

/** Asks for a code for `typed` on /login, then sends `code` (the right one by default). */
async function signInWithPhone(
  client: any,
  sent: { body: string }[],
  typed: string,
  code?: string
) {
  const asked = await client
    .post('/login/phone')
    .form({ phone: typed })
    .withCsrfToken()
    .redirects(0)
  assertRedirect(asked, '/login/code')
  return client
    .post('/login/code')
    .withSession(asked.session())
    .form({ code: code ?? codeIn(sent) })
    .withCsrfToken()
    .redirects(0)
}

test.group('Phone sign-in / choosing the form', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('phones get the phone form first, computers the email one', async ({ client, assert }) => {
    const phone = await client.get('/login').header('user-agent', IPHONE).accept('json')
    assert.equal(phone.body().method, 'phone')
    assert.isTrue(phone.body().canText)

    const desktop = await client.get('/login').header('user-agent', DESKTOP).accept('json')
    assert.equal(desktop.body().method, 'email')
  })

  test('an asked-for method or an invite email wins', async ({ client, assert }) => {
    const asked = await client
      .get('/login?method=email')
      .header('user-agent', IPHONE)
      .accept('json')
    assert.equal(asked.body().method, 'email')

    const invite = await client
      .get('/login?email=ada@example.com')
      .header('user-agent', IPHONE)
      .accept('json')
    assert.equal(invite.body().method, 'email')

    const phone = await client
      .get('/login?method=phone')
      .header('user-agent', DESKTOP)
      .accept('json')
    assert.equal(phone.body().method, 'phone')
  })

  test('no phone form when texts can never go out', async ({ client, assert, cleanup }) => {
    cleanup(overrideConfig('chatter.sms.driver', 'none'))
    const page = await client.get('/login?method=phone').header('user-agent', IPHONE).accept('json')
    assert.equal(page.body().method, 'email')
    assert.isFalse(page.body().canText)
  })
})

test.group('Phone sign-in / codes', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('a new number makes a phone-only account and goes on to pick a name', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)

    // Typed without the country code, as people do on /login.
    const done = await signInWithPhone(client, sent, '(415) 555-0123')

    assert.equal(sent[0].to, PHONE)
    assertRedirect(done, '/start')
    const user = await User.findByOrFail('phone', PHONE)
    assert.isNull(user.email)
    assert.equal(user.passwordId, `tel:${PHONE}`)
    assert.equal(done.session('auth_web'), user.id)
    assert.notExists(done.session('auth.phone'))
  })

  test('a known number signs in to its account', async ({ client, assert, cleanup }) => {
    const sent = fakeSms(cleanup)
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada', phone: PHONE })

    const done = await signInWithPhone(client, sent, PHONE)

    assertRedirect(done, '/chats')
    assert.equal(done.session('auth_web'), ada.id)
    assert.lengthOf(await User.all(), 1)
  })

  test('on a new device, an account with a password asks for it too (M-C)', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    await givePassword(await User.create({ phone: PHONE, fullName: 'Ada' }))

    const done = await signInWithPhone(client, sent, PHONE)

    assertRedirect(done, '/login/password')
    assert.notExists(done.session('auth_web'))
    assert.equal(done.session('auth.phone'), PHONE)
  })

  test('on a new device, an account with an email gets a link there (M-C)', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const links = fakeMagicLinks()
    cleanup(links.restore)
    const ada = await User.create({
      email: 'ada@example.com',
      fullName: 'Ada',
      phone: PHONE,
      emailVerifiedAt: DateTime.now(),
    })

    const done = await signInWithPhone(client, sent, PHONE)

    assertRedirect(done, '/login')
    assert.notExists(done.session('auth_web'))
    done.assertFlashMessage('success')
    assert.notInclude(JSON.stringify(done.session()), 'ada@example.com')
    const redeemed = await redeemMagicLink(client, links.lastPath())
    assert.equal(redeemed.session('auth_web'), ada.id)
  })

  test('a device that signed in with the number before needs only the code', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const ada = await User.create({
      email: 'ada@example.com',
      fullName: 'Ada',
      phone: PHONE,
      emailVerifiedAt: DateTime.now(),
    })
    await givePassword(ada)

    const asked = await client
      .post('/login/phone')
      .withEncryptedCookie('known_phone', PHONE)
      .form({ phone: PHONE })
      .withCsrfToken()
      .redirects(0)
    const done = await client
      .post('/login/code')
      .withEncryptedCookie('known_phone', PHONE)
      .withSession(asked.session())
      .form({ code: codeIn(sent) })
      .withCsrfToken()
      .redirects(0)

    assertRedirect(done, '/chats')
    assert.equal(done.session('auth_web'), ada.id)
  })

  test('two-factor still applies', async ({ client, assert, cleanup }) => {
    const sent = fakeSms(cleanup)
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada', phone: PHONE })
    await enableTwoFactor(ada)

    const done = await signInWithPhone(client, sent, PHONE)

    assertRedirect(done, '/login/verify')
    assert.notExists(done.session('auth_web'))
  })

  test('a wrong code signs nobody in', async ({ client, assert, cleanup }) => {
    const sent = fakeSms(cleanup)
    const asked = await client.post('/login/phone').form({ phone: PHONE }).withCsrfToken()
    const wrong = codeIn(sent) === '000000' ? '111111' : '000000'

    const done = await client
      .post('/login/code')
      .withSession(asked.session())
      .form({ code: wrong })
      .withCsrfToken()
      .redirects(0)

    assert.notExists(done.session('auth_web'))
    assert.lengthOf(await User.all(), 0)
  })

  test('numbers we cannot text are turned away with a reason', async ({ client, cleanup }) => {
    fakeSms(cleanup)
    const response = await client
      .post('/login/phone')
      .form({ phone: '+44 20 7946 0958' })
      .withCsrfToken()
      .redirects(0)
    response.assertFlashMessage('inputErrorsBag')
  })

  test('asking again too soon goes back to the code already sent', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const ask = () =>
      client.post('/login/phone').form({ phone: PHONE }).withCsrfToken().redirects(0)
    const first = await ask()
    const again = await ask().withSession(first.session())
    assertRedirect(again, '/login/code')
    assert.lengthOf(sent, 1)

    const page = await client.get('/login/code').withSession(again.session()).accept('json')
    assert.isTrue(page.body().codePending)
    assert.closeTo(page.body().resendIn as number, 60, 5)
  })

  test('out of texts: back to email, the same for known and new numbers', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    cleanup(overrideConfig('chatter.sms.ceilings', { code: 0, login: 0, signin: 0 }))
    await User.create({ email: 'ada@example.com', phone: PHONE })

    for (const phone of [PHONE, '+14155550199']) {
      const response = await client
        .post('/login/phone')
        .form({ phone })
        .withCsrfToken()
        .redirects(0)
      assertRedirect(response, '/login')
      assert.include(response.header('location'), 'method=email')
      response.assertFlashMessage(
        'error',
        "We couldn't text that number right now. Use your email instead."
      )
      assert.notExists(response.session('auth.phone'))
    }
    assert.lengthOf(sent, 0)
  })
})

test.group('Phone sign-in / phone-only accounts', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('sign in with the number and a password', async ({ client, assert }) => {
    const user = await givePassword(await User.create({ phone: PHONE, fullName: 'Ada' }))
    const { nonce, session } = await challenge('login')
    const keys = await passwordKeys(`tel:${PHONE}`)

    const done = await client
      .post('/login/password')
      .withSession({ 'auth.phone': PHONE, ...session })
      .json({ signature: signChallenge(keys.signer, 'login', `tel:${PHONE}`, nonce) })
      .withCsrfToken()
      .redirects(0)

    assertRedirect(done, '/chats')
    assert.equal(done.session('auth_web'), user.id)
  })

  test('have initials', async ({ assert }) => {
    const phoneOnly = await User.create({ phone: PHONE })
    assert.equal(phoneOnly.initials, '23')
  })

  test('confirm with a texted code, and the number cannot be removed', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const user = await User.create({ phone: PHONE, fullName: 'Ada' })

    const page = await client.get('/settings/security/confirm').loginAs(user).accept('json')
    assert.isTrue(page.body().canText)

    const texted = await client
      .post('/settings/security/confirm/text')
      .loginAs(user)
      .withCsrfToken()
      .redirects(0)
    assertRedirect(texted, '/settings/security/confirm')
    assert.equal(sent[0].to, PHONE)

    const confirmed = await client
      .post('/settings/security/confirm')
      .loginAs(user)
      .withSession(texted.session())
      .json({ code: codeIn(sent) })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(confirmed, '/settings/security')
    assert.exists(confirmed.session('auth.confirmed_at'))

    await client
      .post('/settings/phone/remove')
      .loginAs(user)
      .withSession(recentlyConfirmed())
      .withCsrfToken()
      .redirects(0)
    await user.refresh()
    assert.equal(user.phone, PHONE)
  })

  test('email accounts keep salting their password with the email', async ({ assert }) => {
    // Same salt as before phone-only accounts, so existing passwords still work.
    const ada = await User.create({ email: 'Ada@Example.com' })
    assert.equal(ada.passwordId, 'ada@example.com')
  })
})
