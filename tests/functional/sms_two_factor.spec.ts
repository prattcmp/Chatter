import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import User from '#models/user'
import SmsService from '#services/sms_service'
import TwoFactorService from '#services/two_factor_service'
import {
  assertNext,
  assertRedirect,
  enableTwoFactor,
  overrideConfig,
  recentlyConfirmed,
  resetDatabase,
} from '#tests/helpers'

/**
 * Two-factor authentication by text message: set up from Settings (or
 * right after signing up), optionally also becoming the number people can
 * message you at, and used at sign-in.
 */

const PHONE = '+14155550123'
const OTHER_PHONE = '+14155550124'
const THIRD_PHONE = '+14155550125'

// A sign-in waiting for its 2FA code, as SignInService stores it.
const pendingFor = (user: User) => ({
  'auth.pending': {
    userId: user.id,
    redirectRoute: 'chats',
    expiresAt: DateTime.now().plus({ minutes: 10 }).toISO(),
  },
})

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
    .accept('json')
    .redirects(0)
}

test.group('SMS two-factor / setting up', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  let sent: ReturnType<typeof SmsService.fake>['sent']
  group.each.setup(() => {
    const sms = SmsService.fake()
    sent = sms.sent
    return sms.restore
  })

  test('turning it on shares the number for messaging if checked, and keeps app codes', async ({
    client,
    assert,
  }) => {
    const ada = await person()
    // Like other security changes, it needs a recent confirmation.
    const unconfirmed = await client
      .get('/settings/security/two-factor/sms')
      .loginAs(ada)
      .redirects(0)
    assertRedirect(unconfirmed, '/settings/security/confirm')

    // The checkbox starts checked, so the form sends it.
    const done = await setUp(client, ada, sent, {
      phone: '+1 415 555 0123',
      shareForMessaging: 'true',
    })
    assertNext(done, '/settings/security/recovery-codes')
    assert.lengthOf(done.body().recoveryCodes, 8)
    await ada.refresh()
    assert.equal(ada.twoFactorPhone, PHONE)
    assert.equal(ada.phone, PHONE)
    assert.isTrue(ada.hasTwoFactor)
    assert.isFalse(ada.hasAuthenticator)

    // Unchecked, the number is only for codes.
    const bob = await person('bob@example.com')
    await setUp(client, bob, sent, { phone: OTHER_PHONE })
    await bob.refresh()
    assert.equal(bob.twoFactorPhone, OTHER_PHONE)
    assert.isNull(bob.phone)

    // With an authenticator app already on, the recovery codes stay.
    const grace = await person('grace@example.com')
    const { recoveryCodes } = await enableTwoFactor(grace)
    const withApp = await setUp(client, grace, sent, { phone: THIRD_PHONE })
    assertNext(withApp, '/settings/security')
    await grace.refresh()
    assert.isTrue(await TwoFactorService.verify(grace, recoveryCodes[0]))
  })

  test('a wrong code turns nothing on, and turning it off takes a texted code', async ({
    client,
    assert,
  }) => {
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
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  let sent: ReturnType<typeof SmsService.fake>['sent']
  group.each.setup(() => {
    const sms = SmsService.fake()
    sent = sms.sent
    return sms.restore
  })

  test('text-only accounts get one texted code; when texts run out, recovery codes work', async ({
    client,
    assert,
    cleanup,
  }) => {
    const ada = await person()
    await TwoFactorService.enableSms(ada, PHONE)

    const page = await client.get('/login/verify').withSession(pendingFor(ada)).accept('json')
    page.assertStatus(200)
    assert.lengthOf(sent, 1)
    assert.equal(sent[0].to, PHONE)
    assert.isTrue(page.body().textSent)
    assert.equal(page.body().phoneEnding, '23')

    // Reloading doesn't text again.
    await client
      .get('/login/verify')
      .withSession({ ...pendingFor(ada), ...page.session() })
      .accept('json')
    assert.lengthOf(sent, 1)

    const done = await client
      .post('/login/verify')
      .withSession({ ...pendingFor(ada), ...page.session() })
      .form({ code: codeIn(sent) })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(done, '/chats')
    assert.exists(done.session('auth_web'))

    cleanup(overrideConfig('chatter.sms.ceilings', { code: 0, signin: 0 }))
    const bob = await person('bob@example.com')
    const recoveryCodes = await TwoFactorService.enableSms(bob, OTHER_PHONE)
    const failed = await client.get('/login/verify').withSession(pendingFor(bob)).accept('json')
    assert.isTrue(failed.body().textFailed)
    const recovered = await client
      .post('/login/verify')
      .withSession(pendingFor(bob))
      .form({ code: recoveryCodes![0] })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(recovered, '/chats')
  })

  test('with an app too, a text is sent only when asked, and works for no other account', async ({
    client,
    assert,
  }) => {
    const ada = await person()
    const bob = await person('bob@example.com')
    await enableTwoFactor(ada)
    await TwoFactorService.enableSms(ada, PHONE)
    await TwoFactorService.enableSms(bob, PHONE)

    await client.get('/login/verify').withSession(pendingFor(ada)).accept('json')
    assert.lengthOf(sent, 0)

    const texted = await client
      .post('/login/verify/text')
      .withSession(pendingFor(ada))
      .withCsrfToken()
      .redirects(0)
    assertRedirect(texted, '/login/verify')
    assert.lengthOf(sent, 1)

    const asBob = await client
      .post('/login/verify')
      .withSession({ ...texted.session(), ...pendingFor(bob) })
      .form({ code: codeIn(sent) })
      .withCsrfToken()
      .redirects(0)
    assert.notExists(asBob.session('auth_web'))

    const done = await client
      .post('/login/verify')
      .withSession({ ...pendingFor(ada), ...texted.session() })
      .form({ code: codeIn(sent) })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(done, '/chats')
  })
})
