import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import SmsService from '#services/sms_service'
import TwoFactorService from '#services/two_factor_service'
import { assertRedirect, enableTwoFactor, overrideConfig, recentlyConfirmed } from '#tests/helpers'

/**
 * Two-factor authentication by text message: set up from Settings (or
 * right after signing up), optionally also becoming the number people can
 * message you at, and used at sign-in.
 */

const PHONE = '+14155550123'

// A sign-in waiting for its 2FA code, as SignInService stores it.
const pendingFor = (user: User) => ({
  'auth.pending': {
    userId: user.id,
    redirectRoute: 'chats',
    expiresAt: DateTime.now().plus({ minutes: 10 }).toISO(),
  },
})

function fakeSms(cleanup: (fn: () => void) => void) {
  const sms = SmsService.fake()
  cleanup(sms.restore)
  return sms.sent
}

const codeIn = (sent: { body: string }[]) => /\b(\d{6})\b/.exec(sent.at(-1)!.body)![1]
const wrongCode = (sent: { body: string }[]) => (codeIn(sent) === '000000' ? '111111' : '000000')

async function person(email = 'ada@example.com') {
  return User.create({ email, fullName: 'Ada Lovelace', emailVerifiedAt: DateTime.now() })
}

/** Sets up text-message 2FA through the settings pages; returns the last response. */
async function setUp(
  client: any,
  user: User,
  sent: { body: string }[],
  form: Record<string, string>
) {
  const asked = await client
    .post('/settings/security/two-factor/sms')
    .loginAs(user)
    .withSession(recentlyConfirmed())
    .withCsrfToken()
    .form(form)
    .redirects(0)
  assertRedirect(asked, '/settings/security/two-factor/sms')
  return client
    .post('/settings/security/two-factor/sms/verify')
    .loginAs(user)
    .withSession({ ...asked.session(), ...recentlyConfirmed() })
    .withCsrfToken()
    .form({ code: codeIn(sent) })
    .withInertia()
    .redirects(0)
}

test.group('SMS two-factor / setting up', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('turning it on also adds the number for messaging, by default', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const ada = await person()
    // The checkbox starts checked, so the form sends it.
    const done = await setUp(client, ada, sent, {
      phone: '+1 415 555 0123',
      shareForMessaging: 'true',
    })
    done.assertStatus(200)
    done.assertInertiaComponent('settings/recovery_codes')
    assert.lengthOf(done.body().props.recoveryCodes, 8)

    await ada.refresh()
    assert.equal(ada.twoFactorPhone, PHONE)
    assert.equal(ada.phone, PHONE)
    assert.isTrue(ada.hasTwoFactor)
    assert.isFalse(ada.hasAuthenticator)
  })

  test('unchecked, the number is only for codes', async ({ client, assert, cleanup }) => {
    const sent = fakeSms(cleanup)
    const ada = await person()
    await setUp(client, ada, sent, { phone: PHONE })
    await ada.refresh()
    assert.equal(ada.twoFactorPhone, PHONE)
    assert.isNull(ada.phone)
  })

  test('with an authenticator app already on, the recovery codes stay', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const ada = await person()
    const { recoveryCodes } = await enableTwoFactor(ada)
    const done = await setUp(client, ada, sent, { phone: PHONE })
    assertRedirect(done, '/settings/security')
    await ada.refresh()
    assert.isTrue(await TwoFactorService.verify(ada, recoveryCodes[0]))
  })

  test('a wrong code turns nothing on', async ({ client, assert, cleanup }) => {
    const sent = fakeSms(cleanup)
    const ada = await person()
    const asked = await client
      .post('/settings/security/two-factor/sms')
      .loginAs(ada)
      .withSession(recentlyConfirmed())
      .withCsrfToken()
      .form({ phone: PHONE })
      .redirects(0)
    await client
      .post('/settings/security/two-factor/sms/verify')
      .loginAs(ada)
      .withSession({ ...asked.session(), ...recentlyConfirmed() })
      .withCsrfToken()
      .form({ code: wrongCode(sent) })
      .redirects(0)
    await ada.refresh()
    assert.isNull(ada.twoFactorPhone)
  })

  test('needs a recent confirmation, like other security changes', async ({ client }) => {
    const ada = await person()
    const response = await client.get('/settings/security/two-factor/sms').loginAs(ada).redirects(0)
    assertRedirect(response, '/settings/security/confirm')
  })

  test('turning it off takes a texted code', async ({ client, assert, cleanup }) => {
    const sent = fakeSms(cleanup)
    const ada = await person()
    await setUp(client, ada, sent, { phone: PHONE })
    // Turning it on signed out other sessions; continue as one signed in since.
    await ada.refresh()
    const current = () => recentlyConfirmed({ 'auth.session_version': ada.sessionVersion })

    const texted = await client
      .post('/settings/security/two-factor/sms/code')
      .loginAs(ada)
      .withSession(current())
      .withCsrfToken()
      .redirects(0)
    assert.equal(sent.at(-1)!.to, PHONE)

    const wrong = await client
      .post('/settings/security/two-factor/sms/disable')
      .loginAs(ada)
      .withSession({ ...texted.session(), ...current() })
      .withCsrfToken()
      .form({ smsCode: wrongCode(sent) })
      .redirects(0)
    await ada.refresh()
    assert.isTrue(ada.hasSmsTwoFactor)

    await client
      .post('/settings/security/two-factor/sms/disable')
      .loginAs(ada)
      .withSession({ ...wrong.session(), ...current() })
      .withCsrfToken()
      .form({ smsCode: codeIn(sent) })
      .redirects(0)
    await ada.refresh()
    assert.isFalse(ada.hasTwoFactor)
    assert.isNull(ada.twoFactorRecoveryCodes)
  })
})

test.group('SMS two-factor / signing in', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  async function withSms(user: User) {
    return TwoFactorService.enableSms(user, PHONE)
  }

  test('text-only accounts are texted a code on the 2FA step, once', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const ada = await person()
    await withSms(ada)

    const page = await client.get('/login/verify').withSession(pendingFor(ada)).withInertia()
    page.assertStatus(200)
    assert.lengthOf(sent, 1)
    assert.equal(sent[0].to, PHONE)
    assert.isTrue(page.body().props.textSent)
    assert.equal(page.body().props.phoneEnding, '23')

    // Reloading doesn't text again.
    await client
      .get('/login/verify')
      .withSession({ ...pendingFor(ada), ...page.session() })
      .withInertia()
    assert.lengthOf(sent, 1)

    const done = await client
      .post('/login/verify')
      .withSession({ ...pendingFor(ada), ...page.session() })
      .form({ code: codeIn(sent) })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(done, '/chats')
    assert.exists(done.session('auth_web'))
  })

  test('with an app too, a text is sent only when asked', async ({ client, assert, cleanup }) => {
    const sent = fakeSms(cleanup)
    const ada = await person()
    await enableTwoFactor(ada)
    await withSms(ada)

    await client.get('/login/verify').withSession(pendingFor(ada)).withInertia()
    assert.lengthOf(sent, 0)

    const texted = await client
      .post('/login/verify/text')
      .withSession(pendingFor(ada))
      .withCsrfToken()
      .redirects(0)
    assertRedirect(texted, '/login/verify')
    assert.lengthOf(sent, 1)

    const done = await client
      .post('/login/verify')
      .withSession({ ...pendingFor(ada), ...texted.session() })
      .form({ code: codeIn(sent) })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(done, '/chats')
  })

  test("one account's texted code doesn't work for another", async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const ada = await person()
    const bob = await person('bob@example.com')
    await withSms(ada)
    await withSms(bob)
    const texted = await client
      .post('/login/verify/text')
      .withSession(pendingFor(ada))
      .withCsrfToken()
      .redirects(0)

    const response = await client
      .post('/login/verify')
      .withSession({ ...texted.session(), ...pendingFor(bob) })
      .form({ code: codeIn(sent) })
      .withCsrfToken()
      .redirects(0)
    assert.notExists(response.session('auth_web'))
  })

  test('when texts run out, recovery codes still sign in', async ({ client, assert, cleanup }) => {
    fakeSms(cleanup)
    cleanup(overrideConfig('chatter.sms.ceilings', { code: 0, signin: 0 }))
    const ada = await person()
    const recoveryCodes = await withSms(ada)

    const page = await client.get('/login/verify').withSession(pendingFor(ada)).withInertia()
    assert.isTrue(page.body().props.textFailed)

    const done = await client
      .post('/login/verify')
      .withSession(pendingFor(ada))
      .form({ code: recoveryCodes![0] })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(done, '/chats')
  })

  test('sign-in texts are limited per account, not by codes to the number', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const ada = await person()
    const mallory = await person('mallory@example.com')
    await withSms(ada)

    // Someone pesters Ada's number from their own settings until it's limited.
    for (let i = 0; i < 4; i++) {
      await client
        .post('/settings/phone')
        .loginAs(mallory)
        .withCsrfToken()
        .form({ phone: PHONE })
        .redirects(0)
    }
    const before = sent.length

    // Ada can still get her sign-in code.
    await client
      .post('/login/verify/text')
      .withSession(pendingFor(ada))
      .withCsrfToken()
      .redirects(0)
    assert.equal(sent.length, before + 1)
  })
})
