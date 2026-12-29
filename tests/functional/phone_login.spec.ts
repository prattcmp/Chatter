import { test } from '@japa/runner'
import User from '#models/user'
import { signChallenge } from '#shared/e2ee/password'
import { DateTime } from 'luxon'
import { submit, api } from '#tests/api'
import {
  TEST_PASSWORD,
  assertRedirect,
  challenge,
  enableTwoFactor,
  fakeMagicLinks,
  redeemMagicLink,
  givePassword,
  overrideConfig,
  passwordKeys,
  passwordProof,
  recentlyConfirmed,
  withSignIn,
} from '#tests/helpers'
import { fakeTexts, texts } from '#tests/sms'

/**
 * Signing in or up with a phone number (/login on phones): a texted code
 * signs in to the account with that number, or makes a phone-only one.
 */

const PHONE = '+14155550123'
const ADA_PHONE = '+14155550124'
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'
const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15'

/** Asks for a code for `typed` on /login, then sends `code` (the right one by default). */
async function signInWithPhone(client: any, typed: string, code?: string) {
  const asked = await submit(client, '/login/phone', { form: { phone: typed } })
  assertRedirect(asked, '/login/code')
  return submit(client, '/login/code', {
    session: asked.session(),
    form: { code: code ?? texts.code },
  })
}

test.group('Phone sign-in / choosing the form', (group) => {
  withSignIn(group)

  test('phones get the phone form first unless asked otherwise, none if texts never go', async ({
    client,
    assert,
    cleanup,
  }) => {
    const method = async (path: string, userAgent: string) => {
      const page = await client.get(path).header('user-agent', userAgent).accept('json')
      return page.body() as { method: string; canText: boolean }
    }
    const methodOf = async (path: string, userAgent: string) => {
      const page = await method(path, userAgent)
      return page.method
    }

    const phone = await method('/login', IPHONE)
    assert.equal(phone.method, 'phone')
    assert.isTrue(phone.canText)
    assert.equal(await methodOf('/login', DESKTOP), 'email')

    // An asked-for method or an invite email wins.
    assert.equal(await methodOf('/login?method=email', IPHONE), 'email')
    assert.equal(await methodOf('/login?email=ada@example.com', IPHONE), 'email')
    assert.equal(await methodOf('/login?method=phone', DESKTOP), 'phone')

    cleanup(overrideConfig('chatter.sms.driver', 'none'))
    const none = await method('/login?method=phone', IPHONE)
    assert.equal(none.method, 'email')
    assert.isFalse(none.canText)
  })
})

/**
 * Each number can be texted once a minute from one network (PhoneLoginService),
 * so tests that sign in more than once use a different number each time.
 */
test.group('Phone sign-in / codes', (group) => {
  withSignIn(group)
  group.each.setup(fakeTexts)

  test('a wrong code signs nobody in; a right one makes a phone-only account or signs in', async ({
    client,
    assert,
  }) => {
    const asked = await client.post('/login/phone').form({ phone: '+14155550125' }).withCsrfToken()
    const wrong = await submit(client, '/login/code', {
      session: asked.session(),
      form: { code: texts.wrongCode },
    })
    assert.notExists(wrong.session('auth_web'))
    assert.lengthOf(await User.all(), 0)

    // Typed without the country code, as people do on /login.
    const created = await signInWithPhone(client, '(415) 555-0123')
    assert.equal(texts.sent.at(-1)!.to, PHONE)
    assertRedirect(created, '/start')
    const user = await User.findByOrFail('phone', PHONE)
    assert.isNull(user.email)
    assert.equal(user.passwordId, `tel:${PHONE}`)
    assert.equal(created.session('auth_web'), user.id)
    assert.notExists(created.session('auth.phone'))

    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada', phone: ADA_PHONE })
    const signedIn = await signInWithPhone(client, ADA_PHONE)
    assertRedirect(signedIn, '/chats')
    assert.equal(signedIn.session('auth_web'), ada.id)
    assert.lengthOf(await User.all(), 2)
  })

  test('on a new device, an account with a password or email needs it too (M-C)', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await givePassword(await User.create({ phone: PHONE, fullName: 'Grace' }))
    const ada = await User.create({
      email: 'ada@example.com',
      fullName: 'Ada',
      phone: ADA_PHONE,
      emailVerifiedAt: DateTime.now(),
    })

    const password = await signInWithPhone(client, PHONE)
    assertRedirect(password, '/login/password')
    assert.notExists(password.session('auth_web'))
    assert.equal(password.session('auth.phone'), PHONE)

    const emailed = await signInWithPhone(client, ADA_PHONE)
    assertRedirect(emailed, '/login')
    assert.notExists(emailed.session('auth_web'))
    emailed.assertFlashMessage('success')
    assert.notInclude(JSON.stringify(emailed.session()), 'ada@example.com')
    const redeemed = await redeemMagicLink(client, links.lastPath())
    assert.equal(redeemed.session('auth_web'), ada.id)
  })

  test('a device that used the number before needs only the code; 2FA still applies', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({
      email: 'ada@example.com',
      fullName: 'Ada',
      phone: PHONE,
      emailVerifiedAt: DateTime.now(),
    })
    await givePassword(ada)

    const asked = await submit(client, '/login/phone', {
      form: { phone: PHONE },
    }).withEncryptedCookie('known_phone', PHONE)
    const known = await submit(client, '/login/code', {
      session: asked.session(),
      form: { code: texts.code },
    }).withEncryptedCookie('known_phone', PHONE)
    assertRedirect(known, '/chats')
    assert.equal(known.session('auth_web'), ada.id)

    const bob = await User.create({ email: 'bob@example.com', fullName: 'Bob', phone: ADA_PHONE })
    await enableTwoFactor(bob)
    const twoFactor = await signInWithPhone(client, ADA_PHONE)
    assertRedirect(twoFactor, '/login/verify')
    assert.notExists(twoFactor.session('auth_web'))
  })

  test('unsupported numbers, asking again too soon, and running out of texts', async ({
    client,
    assert,
    cleanup,
  }) => {
    // Numbers we cannot text are turned away with a reason.
    const unsupported = await submit(client, '/login/phone', {
      form: { phone: '+44 20 7946 0958' },
    })
    unsupported.assertFlashMessage('inputErrorsBag')

    // Asking again too soon goes back to the code already sent.
    const ask = (phone: string) => submit(client, '/login/phone', { form: { phone } })
    const first = await ask(PHONE)
    const again = await ask(PHONE).withSession(first.session())
    assertRedirect(again, '/login/code')
    assert.lengthOf(texts.sent, 1)
    const page = await client.get('/login/code').withSession(again.session()).accept('json')
    assert.isTrue(page.body().codePending)
    assert.closeTo(page.body().resendIn as number, 60, 5)

    // Out of texts: back to email, the same for known and new numbers.
    cleanup(overrideConfig('chatter.sms.ceilings', { code: 0, login: 0, signin: 0 }))
    await User.create({ email: 'ada@example.com', phone: ADA_PHONE })
    for (const phone of [ADA_PHONE, '+14155550199']) {
      const response = await ask(phone)
      assertRedirect(response, '/login')
      assert.include(response.header('location'), 'method=email')
      response.assertFlashMessage(
        'error',
        "We couldn't text that number right now. Use your email instead."
      )
      assert.notExists(response.session('auth.phone'))
    }
    assert.lengthOf(texts.sent, 1)
  })
})

test.group('Phone sign-in / phone-only accounts', (group) => {
  withSignIn(group)
  group.each.setup(fakeTexts)

  test('sign in with the number and a password, which is salted with the number', async ({
    client,
    assert,
  }) => {
    const user = await givePassword(await User.create({ phone: PHONE, fullName: 'Ada' }))
    const { nonce, session } = await challenge('login')
    const keys = await passwordKeys(`tel:${PHONE}`)

    const done = await submit(client, '/login/password', {
      session: { 'auth.phone': PHONE, ...session },
      json: { signature: signChallenge(keys.signer, 'login', `tel:${PHONE}`, nonce) },
    })

    assertRedirect(done, '/chats')
    assert.equal(done.session('auth_web'), user.id)

    // Without a name, the initials come from the number.
    const nameless = await User.create({ phone: ADA_PHONE })
    assert.equal(nameless.initials, '24')
    // Email accounts keep the same salt as before phone-only accounts, so
    // existing passwords still work.
    const ada = await User.create({ email: 'Ada@Example.com' })
    assert.equal(ada.passwordId, 'ada@example.com')
  })

  test('confirm with a texted code, and the number cannot be removed', async ({
    client,
    assert,
  }) => {
    const user = await User.create({ phone: PHONE, fullName: 'Ada' })

    const page = await api(client, user).get('/settings/security/confirm')
    assert.isTrue(page.body().canText)

    const texted = await submit(client, '/settings/security/confirm/text', { as: user })
    assertRedirect(texted, '/settings/security/confirm')
    assert.equal(texts.sent[0].to, PHONE)

    const confirmed = await submit(client, '/settings/security/confirm', {
      as: user,
      session: texted.session(),
      json: { code: texts.code },
    })
    assertRedirect(confirmed, '/settings/security')
    assert.exists(confirmed.session('auth.confirmed_at'))

    await submit(client, '/settings/phone/remove', { as: user, session: recentlyConfirmed() })
    await user.refresh()
    assert.equal(user.phone, PHONE)
  })
})

/**
 * A password only works with the email or number its account signed up with
 * (User.passwordId), so someone signing in with another one types that too.
 */
test.group('Phone sign-in / a password that goes with something else', (group) => {
  withSignIn(group)
  group.each.setup(fakeTexts)

  const passwordPage = async (client: any, session: Record<string, unknown>) => {
    const page = await client.get('/login/password').withSession(session).accept('json')
    return page.body()
  }

  const signIn = async (
    client: any,
    session: Record<string, unknown>,
    signedUpAs: string,
    password = TEST_PASSWORD
  ) => {
    const proof = await passwordProof(signedUpAs, password, 'login')
    return submit(client, '/login/password', {
      session: { ...session, ...proof.session },
      json: { signature: proof.signature },
    }).header('referrer', '/login/password')
  }

  test('an account made with an email signs in by phone on a new device', async ({
    client,
    assert,
  }) => {
    const ada = await givePassword(
      await User.create({
        email: 'ada@example.com',
        fullName: 'Ada',
        phone: ADA_PHONE,
        emailVerifiedAt: DateTime.now(),
      })
    )

    const coded = await signInWithPhone(client, ADA_PHONE)
    assertRedirect(coded, '/login/password')
    const page = await passwordPage(client, coded.session())
    // It says which kind to type, never the address: numbers change hands.
    assert.equal(page.signedUpWith, 'email')
    assert.isTrue(page.canEmailLink)
    assert.notInclude(JSON.stringify(page), 'ada@example.com')
    assert.notInclude(JSON.stringify(coded.session()), 'ada@example.com')

    const wrong = await signIn(client, coded.session(), 'ada@example.com', 'wrong-password')
    assert.notExists(wrong.session('auth_web'))
    const stranger = await signIn(client, coded.session(), 'eve@example.com')
    assert.notExists(stranger.session('auth_web'))

    const done = await signIn(client, coded.session(), 'ada@example.com')
    assertRedirect(done, '/chats')
    assert.equal(done.session('auth_web'), ada.id)
    done.assertSessionMissing('auth.phone_proven')
  })

  test('a phone-only account that changed its number still gets in with its password', async ({
    client,
    assert,
  }) => {
    const user = await givePassword(await User.create({ phone: PHONE, fullName: 'Grace' }))
    user.phone = ADA_PHONE
    await user.save()

    const coded = await signInWithPhone(client, ADA_PHONE)
    assertRedirect(coded, '/login/password')
    const page = await passwordPage(client, coded.session())
    assert.equal(page.signedUpWith, 'phone')
    // No email to send a link to.
    assert.isFalse(page.canEmailLink)

    const done = await signIn(client, coded.session(), `tel:${PHONE}`)
    assertRedirect(done, '/chats')
    assert.equal(done.session('auth_web'), user.id)
  })

  test('without the texted code, the page says the same for every number', async ({
    client,
    assert,
  }) => {
    await givePassword(
      await User.create({
        email: 'ada@example.com',
        fullName: 'Ada',
        phone: ADA_PHONE,
        emailVerifiedAt: DateTime.now(),
      })
    )
    const links = fakeMagicLinks()
    try {
      const sessions: Record<string, string>[] = [
        { 'auth.phone': PHONE },
        { 'auth.phone': ADA_PHONE },
        // The code was for another number.
        { 'auth.phone': ADA_PHONE, 'auth.phone_proven': PHONE },
      ]
      for (const session of sessions) {
        const page = await passwordPage(client, session)
        assert.isNull(page.signedUpWith)
        assert.isFalse(page.canEmailLink)
        assert.equal(page.passwordId, `tel:${session['auth.phone']}`)

        const link = await submit(client, '/login/link', { session })
        assertRedirect(link, '/login')
      }
      assert.lengthOf(links.sent(), 0)
    } finally {
      links.restore()
    }
  })

  test('after the code, a link can go to the account’s email instead', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    const ada = await givePassword(
      await User.create({
        email: 'ada@example.com',
        fullName: 'Ada',
        phone: ADA_PHONE,
        emailVerifiedAt: DateTime.now(),
      })
    )
    const coded = await signInWithPhone(client, ADA_PHONE)
    assert.lengthOf(links.sent(), 0)

    const asked = await submit(client, '/login/link', { session: coded.session() })
    assertRedirect(asked, '/login/password')
    asked.assertFlashMessage('success')
    assert.notInclude(JSON.stringify(asked.session()), 'ada@example.com')
    assert.lengthOf(links.sent(), 1)

    const redeemed = await redeemMagicLink(client, links.lastPath())
    assert.equal(redeemed.session('auth_web'), ada.id)
  })
})
