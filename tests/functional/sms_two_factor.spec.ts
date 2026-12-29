import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import User from '#models/user'
import TwoFactorService from '#services/two_factor_service'
import { submit } from '#tests/api'
import {
  assertNext,
  assertRedirect,
  enableTwoFactor,
  overrideConfig,
  recentlyConfirmed,
  withSignIn,
} from '#tests/helpers'
import { fakeTexts, texts } from '#tests/sms'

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

async function person(email = 'ada@example.com') {
  return User.create({ email, fullName: 'Ada Lovelace', emailVerifiedAt: DateTime.now() })
}

/** Sets up text-message 2FA through the settings pages; returns the last response. */
async function setUp(client: any, user: User, form: Record<string, string>) {
  const asked = await submit(client, '/settings/security/two-factor/sms', {
    as: user,
    session: recentlyConfirmed(),
    form,
  })
  assertRedirect(asked, '/settings/security/two-factor/sms')
  return submit(client, '/settings/security/two-factor/sms/verify', {
    as: user,
    session: { ...asked.session(), ...recentlyConfirmed() },
    form: { code: texts.code },
  }).accept('json')
}

test.group('SMS two-factor / setting up', (group) => {
  withSignIn(group)
  group.each.setup(fakeTexts)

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
    const done = await setUp(client, ada, {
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
    await setUp(client, bob, { phone: OTHER_PHONE })
    await bob.refresh()
    assert.equal(bob.twoFactorPhone, OTHER_PHONE)
    assert.isNull(bob.phone)

    // With an authenticator app already on, the recovery codes stay.
    const grace = await person('grace@example.com')
    const { recoveryCodes } = await enableTwoFactor(grace)
    const withApp = await setUp(client, grace, { phone: THIRD_PHONE })
    assertNext(withApp, '/settings/security')
    await grace.refresh()
    assert.isTrue(await TwoFactorService.verify(grace, recoveryCodes[0]))
  })

  test('a wrong code turns nothing on, and turning it off takes a texted code', async ({
    client,
    assert,
  }) => {
    const ada = await person()
    const asked = await submit(client, '/settings/security/two-factor/sms', {
      as: ada,
      session: recentlyConfirmed(),
      form: { phone: PHONE },
    })
    await submit(client, '/settings/security/two-factor/sms/verify', {
      as: ada,
      session: { ...asked.session(), ...recentlyConfirmed() },
      form: { code: texts.wrongCode },
    })
    await ada.refresh()
    assert.isNull(ada.twoFactorPhone)

    await setUp(client, ada, { phone: PHONE })
    // Turning it on signed out other sessions; continue as one signed in since.
    await ada.refresh()
    const current = () => recentlyConfirmed({ 'auth.session_version': ada.sessionVersion })

    const texted = await submit(client, '/settings/security/two-factor/sms/code', {
      as: ada,
      session: current(),
    })
    assert.equal(texts.sent.at(-1)!.to, PHONE)

    const wrong = await submit(client, '/settings/security/two-factor/sms/disable', {
      as: ada,
      session: { ...texted.session(), ...current() },
      form: { smsCode: texts.wrongCode },
    })
    await ada.refresh()
    assert.isTrue(ada.hasSmsTwoFactor)

    await submit(client, '/settings/security/two-factor/sms/disable', {
      as: ada,
      session: { ...wrong.session(), ...current() },
      form: { smsCode: texts.code },
    })
    await ada.refresh()
    assert.isFalse(ada.hasTwoFactor)
    assert.isNull(ada.twoFactorRecoveryCodes)
  })
})

test.group('SMS two-factor / signing in', (group) => {
  withSignIn(group)
  group.each.setup(fakeTexts)

  test('text-only accounts get one texted code; when texts run out, recovery codes work', async ({
    client,
    assert,
    cleanup,
  }) => {
    const ada = await person()
    await TwoFactorService.enableSms(ada, PHONE)

    const page = await client.get('/login/verify').withSession(pendingFor(ada)).accept('json')
    page.assertStatus(200)
    assert.lengthOf(texts.sent, 1)
    assert.equal(texts.sent[0].to, PHONE)
    assert.isTrue(page.body().textSent)
    assert.equal(page.body().phoneEnding, '23')

    // Reloading doesn't text again.
    await client
      .get('/login/verify')
      .withSession({ ...pendingFor(ada), ...page.session() })
      .accept('json')
    assert.lengthOf(texts.sent, 1)

    const done = await submit(client, '/login/verify', {
      session: { ...pendingFor(ada), ...page.session() },
      form: { code: texts.code },
    })
    assertRedirect(done, '/chats')
    assert.exists(done.session('auth_web'))

    cleanup(overrideConfig('chatter.sms.ceilings', { code: 0, signin: 0 }))
    const bob = await person('bob@example.com')
    const recoveryCodes = await TwoFactorService.enableSms(bob, OTHER_PHONE)
    const failed = await client.get('/login/verify').withSession(pendingFor(bob)).accept('json')
    assert.isTrue(failed.body().textFailed)
    const recovered = await submit(client, '/login/verify', {
      session: pendingFor(bob),
      form: { code: recoveryCodes![0] },
    })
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
    assert.lengthOf(texts.sent, 0)

    const texted = await submit(client, '/login/verify/text', { session: pendingFor(ada) })
    assertRedirect(texted, '/login/verify')
    assert.lengthOf(texts.sent, 1)

    const asBob = await submit(client, '/login/verify', {
      session: { ...texted.session(), ...pendingFor(bob) },
      form: { code: texts.code },
    })
    assert.notExists(asBob.session('auth_web'))

    const done = await submit(client, '/login/verify', {
      session: { ...pendingFor(ada), ...texted.session() },
      form: { code: texts.code },
    })
    assertRedirect(done, '/chats')
  })
})
