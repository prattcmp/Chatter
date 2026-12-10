import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import SmsService from '#services/sms_service'
import TwoFactorService from '#services/two_factor_service'
import { smsDriver } from '#config/chatter'
import { assertRedirect, overrideConfig, recentlyConfirmed } from '#tests/helpers'

/**
 * Texting turned off (SMS_ENABLED=false, or no provider in production):
 * nothing offers to text a code, and nothing that needs one is reachable,
 * but people who already use a number aren't locked out.
 */

const PHONE = '+14155550123'

const pendingFor = (user: User) => ({
  'auth.pending': {
    userId: user.id,
    redirectRoute: 'chats',
    expiresAt: DateTime.now().plus({ minutes: 10 }).toISO(),
  },
})

const person = (extra: Partial<User> = {}) =>
  User.create({
    email: 'ada@example.com',
    fullName: 'Ada Lovelace',
    emailVerifiedAt: DateTime.now(),
    ...extra,
  })

test.group('SMS disabled', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => overrideConfig('chatter.sms.driver', 'none'))
  /** Captures anything that would be texted: nothing should be. */
  let sent: { body: string }[] = []
  group.each.setup(() => {
    const fake = SmsService.fake()
    sent = fake.sent
    return fake.restore
  })

  test('SMS_ENABLED=false wins over a Bird key', ({ assert }) => {
    assert.equal(smsDriver({ enabled: false, hasKey: true, nodeEnv: 'production' }), 'none')
    assert.equal(smsDriver({ enabled: undefined, hasKey: true, nodeEnv: 'production' }), 'bird')
    assert.equal(smsDriver({ enabled: true, hasKey: false, nodeEnv: 'production' }), 'none')
    assert.equal(smsDriver({ enabled: undefined, hasKey: false, nodeEnv: 'development' }), 'log')
  })

  test('settings that text a code go back to Security', async ({ client }) => {
    const ada = await person()
    const session = recentlyConfirmed()
    for (const [method, path] of [
      ['get', '/settings/phone'],
      ['post', '/settings/phone'],
      ['post', '/settings/phone/verify'],
      ['get', '/settings/security/two-factor/sms'],
      ['post', '/settings/security/two-factor/sms'],
      ['post', '/settings/security/two-factor/sms/verify'],
    ] as const) {
      const response = await client[method](path)
        .loginAs(ada)
        .withSession(session)
        .withCsrfToken()
        .form({ phone: PHONE, code: '123456' })
        .redirects(0)
      assertRedirect(response, '/settings/security')
    }
  })

  test('no page offers texting', async ({ client, assert }) => {
    const ada = await person({ phone: PHONE })

    const login = await client.get('/login').withInertia()
    assert.isFalse(login.body().props.canText)

    const security = await client.get('/settings/security').loginAs(ada).withInertia()
    assert.isFalse(security.body().props.canText)

    const setup = await client.get('/account/setup').loginAs(ada).withInertia()
    assert.isFalse(setup.body().props.canText)

    const phoneOnly = await User.create({ phone: '+14155550199', fullName: 'Grace' })
    const confirm = await client.get('/settings/security/confirm').loginAs(phoneOnly).withInertia()
    assert.isFalse(confirm.body().props.canText)
  })

  test('text-only two-factor signs in with a recovery code, and nothing is texted', async ({
    client,
    assert,
  }) => {
    const ada = await person()
    const recoveryCodes = await TwoFactorService.enableSms(ada, PHONE)

    const page = await client.get('/login/verify').withSession(pendingFor(ada)).withInertia()
    assert.isFalse(page.body().props.canText)
    assert.isFalse(page.body().props.textFailed)

    const text = await client
      .post('/login/verify/text')
      .withSession(pendingFor(ada))
      .withCsrfToken()
      .redirects(0)
    assertRedirect(text, '/login/verify')

    const done = await client
      .post('/login/verify')
      .withSession(pendingFor(ada))
      .form({ code: recoveryCodes![0] })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(done, '/chats')
    assert.lengthOf(sent, 0)
  })

  test('text-message two-factor can still be turned off with a recovery code', async ({
    client,
    assert,
  }) => {
    const ada = await person()
    const recoveryCodes = await TwoFactorService.enableSms(ada, PHONE)
    const response = await client
      .post('/settings/security/two-factor/sms/disable')
      .loginAs(ada)
      .withSession(recentlyConfirmed())
      .withCsrfToken()
      .form({ smsCode: recoveryCodes![0] })
      .redirects(0)
    assertRedirect(response, '/settings/security')
    await ada.refresh()
    assert.isFalse(ada.hasSmsTwoFactor)
    assert.lengthOf(sent, 0)
  })
})
