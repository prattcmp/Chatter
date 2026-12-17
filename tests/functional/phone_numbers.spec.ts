import { test } from '@japa/runner'
import { Secret } from '@adonisjs/core/helpers'
import { DateTime } from 'luxon'
import { sqlTime } from '#services/database'
import User from '#models/user'
import PhoneService from '#services/phone_service'
import SmsService, { type SmsPurpose } from '#services/sms_service'
import { defaultPhoneCountry, isUnsupportedPhone, normalizePhone } from '#shared/phone'
import db from '@adonisjs/lucid/services/db'
import { assertRedirect, overrideConfig, recentlyConfirmed, resetDatabase } from '#tests/helpers'
import mail from '@adonisjs/mail/services/main'
import PhoneMovedNotification from '#mails/phone_moved_notification'
import { TestBrowser } from '#tests/chat_helpers'

/**
 * Phone numbers: added to an account only with a texted code, and usable
 * (like an email) to start a chat with someone, without revealing whether
 * the number belongs to anyone.
 */

const BOB_PHONE = '+14155550123'
const OTHER_PHONE = '+14155550124'

async function person(email: string, fullName: string, phone: string | null = null) {
  return User.create({ email, fullName, phone, emailVerifiedAt: DateTime.now() })
}

function fakeSms(cleanup: (fn: () => void) => void) {
  const sms = SmsService.fake()
  cleanup(sms.restore)
  return sms.sent
}

/** The 6-digit code in the newest text, and one that isn't it. */
function codeIn(sent: { body: string }[]) {
  return /\b(\d{6})\b/.exec(sent.at(-1)!.body)![1]
}
const wrongCode = (sent: { body: string }[]) => (codeIn(sent) === '000000' ? '111111' : '000000')

/** Starts verifying `typed` as `user`; returns the session holding the pending code. */
async function requestCode(client: any, user: User, typed: string) {
  const response = await client
    .post('/settings/phone')
    .loginAs(user)
    .withSession(recentlyConfirmed())
    .withCsrfToken()
    .form({ phone: typed })
    .redirects(0)
  response.assertStatus(302)
  return response
}

test.group('Phone numbers / adding one', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  let sent: ReturnType<typeof SmsService.fake>['sent']
  group.each.setup(() => {
    const sms = SmsService.fake()
    sent = sms.sent
    return sms.restore
  })

  test("normalizes numbers, assuming the visitor's country or the US", async ({
    client,
    assert,
  }) => {
    assert.equal(normalizePhone('+1 (415) 555-0123'), BOB_PHONE)
    assert.equal(normalizePhone('001 415 555 0123'), BOB_PHONE)
    assert.isNull(normalizePhone('415 555 0123'))
    assert.isNull(normalizePhone('+1 123'))
    // Only countries we can text.
    assert.equal(normalizePhone('+1 604 555 0123'), '+16045550123')
    assert.isNull(normalizePhone('+44 20 7946 0958'))
    assert.isTrue(isUnsupportedPhone('+44 20 7946 0958'))

    // Common formats without a country code, given a country.
    for (const typed of [
      '(415) 555-0123',
      '(415)555-0123',
      '415-555-0123',
      '415.555.0123',
      '415 555 0123',
      '4155550123',
      '14155550123',
      '1-415-555-0123',
      '+14155550123',
    ]) {
      assert.equal(normalizePhone(typed, 'US'), BOB_PHONE, typed)
      assert.equal(normalizePhone(typed, 'CA'), BOB_PHONE, typed)
    }
    assert.isNull(normalizePhone('415-555-012', 'US'))
    // Elsewhere it's a local number there, never quietly a US one.
    assert.isNull(normalizePhone('4155550123', 'GB'))
    assert.isTrue(isUnsupportedPhone('020 7946 0958', 'GB'))
    assert.equal(normalizePhone('+1 415 555 0123', 'GB'), BOB_PHONE)

    assert.equal(defaultPhoneCountry(undefined), 'US')
    const bob = await person('bob@example.com', 'Bob Babbage')
    for (const [header, country] of [
      ['CA', 'CA'],
      ['GB', 'GB'],
      ['XX', 'US'],
      ['T1', 'US'],
    ]) {
      const page = await client
        .get('/chats')
        .header('cf-ipcountry', header)
        .loginAs(bob)
        .accept('json')
      page.assertStatus(200)
      assert.equal((page.body() as any).phoneCountry, country, header)
    }
  })

  test('a number is saved only with its code; saving or removing it signs out others', async ({
    client,
    assert,
  }) => {
    const bob = await person('bob@example.com', 'Bob Babbage')
    const before = bob.sessionVersion ?? 0
    const verify = (session: Record<string, any>, code: string) =>
      client
        .post('/settings/phone/verify')
        .loginAs(bob)
        .withSession(session)
        .withCsrfToken()
        .form({ code })
        .redirects(0)

    // Five wrong codes and a new one is needed.
    const requested = await requestCode(client, bob, BOB_PHONE)
    let session = requested.session()
    for (let i = 0; i < 5; i++) {
      const wrong = await verify(session, wrongCode(sent))
      session = wrong.session()
    }
    await verify(session, codeIn(sent))
    await bob.refresh()
    assert.isNull(bob.phone)

    const asked = await requestCode(client, bob, '+1 415 555 0123')
    assert.equal(asked.header('location'), '/settings/phone')
    assert.lengthOf(sent, 2)
    assert.equal(sent[1].to, BOB_PHONE)
    await bob.refresh()
    assert.isNull(bob.phone)

    const wrong = await verify(asked.session(), wrongCode(sent))
    wrong.assertStatus(302)
    await bob.refresh()
    assert.isNull(bob.phone)

    const right = await verify(wrong.session(), codeIn(sent))
    right.assertStatus(302)
    assert.equal(right.header('location'), '/settings/security')
    await bob.refresh()
    assert.equal(bob.phone, BOB_PHONE)
    assert.equal(bob.sessionVersion, before + 1)
    // This session stays signed in.
    assert.equal(right.session('auth.session_version'), before + 1)

    const remove = (version: number) =>
      client
        .post('/settings/phone/remove')
        .loginAs(bob)
        .withSession(recentlyConfirmed({ 'auth.session_version': version }))
        .withCsrfToken()
        .redirects(0)

    // A session from before the change was signed out.
    const stale = await remove(before)
    assert.equal(stale.header('location'), '/login')
    await bob.refresh()
    assert.equal(bob.phone, BOB_PHONE)

    const removed = await remove(before + 1)
    removed.assertStatus(302)
    await bob.refresh()
    assert.isNull(bob.phone)
    assert.equal(bob.sessionVersion, before + 2)
  })

  test('refuses short numbers; any 10-digit form is US; 3 codes a day per number', async ({
    client,
    assert,
  }) => {
    const ada = await person('ada@example.com', 'Ada Lovelace')
    const bob = await person('bob@example.com', 'Bob Babbage')

    const short = await client
      .post('/settings/phone')
      .loginAs(bob)
      .withSession(recentlyConfirmed())
      .withCsrfToken()
      .header('referer', '/settings/phone')
      .form({ phone: '555 0123' })
      .redirects(0)
    short.assertStatus(302)
    short.assertFlashMessage('inputErrorsBag', {
      phone: ['Enter a 10-digit number, like (555) 123-4567.'],
    })
    assert.lengthOf(sent, 0)

    for (const typed of ['4155550123', '415-555-0123', '(415) 555 - 0123']) {
      await requestCode(client, bob, typed)
    }
    assert.deepEqual(
      sent.map((text) => text.to),
      [BOB_PHONE, BOB_PHONE, BOB_PHONE]
    )
    // Whichever account asks.
    await requestCode(client, ada, BOB_PHONE)
    assert.lengthOf(sent, 3)
  })

  test("a verified number moves from another account unless it's its only way in (M-C)", async ({
    client,
    assert,
    cleanup,
  }) => {
    const { mails } = mail.fake()
    cleanup(() => mail.restore())
    const phoneOnly = await User.create({ phone: BOB_PHONE, fullName: 'Phone Only' })
    const old = await person('old@example.com', 'Previous Owner', OTHER_PHONE)
    const bob = await person('bob@example.com', 'Bob Babbage')
    assert.isFalse(await PhoneService.assign(bob, BOB_PHONE))

    const asked = await requestCode(client, bob, BOB_PHONE)
    const verified = await client
      .post('/settings/phone/verify')
      .loginAs(bob)
      .withSession(asked.session())
      .form({ code: codeIn(sent) })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(verified, '/settings/phone')
    await phoneOnly.refresh()
    await bob.refresh()
    assert.equal(phoneOnly.phone, BOB_PHONE)
    assert.isNull(bob.phone)

    assert.isTrue(await PhoneService.assign(bob, OTHER_PHONE))
    await old.refresh()
    await bob.refresh()
    assert.isNull(old.phone)
    assert.equal(bob.phone, OTHER_PHONE)
    mails.assertQueued(PhoneMovedNotification, (notice) => notice.email === 'old@example.com')
  })

  test("a session that hasn't just confirmed it's you can't change the number", async ({
    client,
    assert,
  }) => {
    // A number signs in to the account, so a borrowed session mustn't add one.
    const bob = await person('bob@example.com', 'Bob Babbage', BOB_PHONE)

    const page = await client.get('/settings/phone').loginAs(bob).redirects(0)
    assert.equal(page.header('location'), '/settings/security/confirm')

    for (const [path, form] of [
      ['/settings/phone', { phone: '+1 415 555 0199' }],
      ['/settings/phone/verify', { code: '123456' }],
      ['/settings/phone/remove', {}],
    ] as const) {
      const response = await client
        .post(path)
        .loginAs(bob)
        .withSession({ 'auth.confirmed_at': Date.now() - 11 * 60_000 })
        .withCsrfToken()
        .form(form)
        .redirects(0)
      assert.equal(response.header('location'), '/settings/security/confirm', path)
    }
    assert.lengthOf(sent, 0)
    await bob.refresh()
    assert.equal(bob.phone, BOB_PHONE)
  })
})

test.group('Phone numbers / chatting by number', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  let sent: ReturnType<typeof SmsService.fake>['sent']
  group.each.setup(() => {
    const sms = SmsService.fake()
    sent = sms.sent
    return sms.restore
  })

  test('a chat started with a verified number reaches its owner', async ({ client, assert }) => {
    const ada = await TestBrowser.open(client, await person('ada@example.com', 'Ada Lovelace'))
    const bob = await TestBrowser.open(
      client,
      await person('bob@example.com', 'Bob Babbage', BOB_PHONE)
    )
    // However Ada writes it.
    const address = '+1 (415) 555-0123'
    const id = await ada.chat.start([{ address, label: address }], null, 'Hi Bob')
    await bob.chat.catchUp()
    assert.deepEqual(bob.transcript(id), ['Ada Lovelace: Hi Bob'])
  })

  test('a number with no account is never texted, and verifying it picks up the chat', async ({
    client,
    assert,
  }) => {
    const ada = await TestBrowser.open(client, await person('ada@example.com', 'Ada Lovelace'))
    const id = await ada.chat.start([{ address: BOB_PHONE, label: BOB_PHONE }], null, 'Join me!')
    assert.lengthOf(await db.from('chat_invitations'), 1)
    assert.lengthOf(await db.from('invite_emails'), 0)
    assert.lengthOf(sent, 0)

    const user = await person('bob@example.com', 'Bob Babbage')
    const bob = await TestBrowser.open(client, user)
    await PhoneService.assign(user, BOB_PHONE)
    ada.offset = 31_000 // Ada's next look for people who haven't joined
    await ada.chat.catchUp()
    await bob.chat.catchUp()
    assert.deepEqual(bob.transcript(id), ['Ada Lovelace: Join me!'])
  })
})

const text = (to: string, purpose: SmsPurpose) => SmsService.sendCode(to, '123456', purpose)

test.group('Phone numbers / monthly budget', (group) => {
  group.each.setup(resetDatabase)

  const spend = (units: number, sentAt = DateTime.utc()) =>
    db
      .table('sms_usage')
      .insert({ country: 'US', purpose: 'code', units, sent_at: sqlTime(sentAt) })

  test('stops at $5 a month, not counting last month; Canadian texts count for more', async ({
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    await spend(5000, DateTime.utc().startOf('month').minus({ minutes: 1 }))
    await spend(4940)
    // Nothing is texted to other countries.
    assert.isFalse(await text('+442079460958', 'code'))
    assert.isTrue(await text('+16045550123', 'signin'))
    assert.isFalse(await text('+16045550123', 'signin'))
    assert.isTrue(await text(BOB_PHONE, 'signin'))
    assert.isFalse(await text(BOB_PHONE, 'signin'))
    assert.lengthOf(sent, 2)
  })

  test('the end of the budget is kept for two-factor codes', async ({ assert, cleanup }) => {
    fakeSms(cleanup)
    await spend(3750)
    assert.isFalse(await text(BOB_PHONE, 'code'))
    assert.isFalse(await text(BOB_PHONE, 'login'))
    assert.isTrue(await text(BOB_PHONE, 'signin'))
  })

  test('a failed send gives its units back', async ({ assert, cleanup }) => {
    // No fake, and no provider (as in production without a key): it fails.
    cleanup(overrideConfig('chatter.sms.driver', 'none'))
    assert.isFalse(await text(BOB_PHONE, 'code'))
    assert.equal(await SmsService.usedThisMonth(), 0)
  })
})

test.group('Phone numbers / Bird', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => overrideConfig('chatter.sms.driver', 'bird'))
  group.each.setup(() => overrideConfig('chatter.sms.birdApiKey', new Secret('bk_us1_test')))

  /** Stands in for Bird: each request gets the next answer. */
  function fakeBird(
    cleanup: (fn: () => void) => void,
    answers: { status?: number; body: object }[]
  ) {
    const real = globalThis.fetch
    const requests: { url: string; authorization: string; body: any }[] = []
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init)
      const { hostname } = new URL(request.url)
      // Our own server may be called; nothing else, ever.
      if (hostname === 'localhost') return real(request)
      if (!hostname.endsWith('.bird.com')) throw new Error(`Unexpected request to ${hostname}`)
      const authorization = request.headers.get('authorization')!
      requests.push({ url: request.url, authorization, body: await request.json() })
      const { status = 200, body } = answers.shift()!
      return Response.json(body, { status })
    }
    cleanup(() => {
      globalThis.fetch = real
    })
    return requests
  }

  /** Sends `code` back; returns the next response, whose session continues. */
  const answer = (client: any, user: User, previous: any, code: string) =>
    client
      .post('/settings/phone/verify')
      .loginAs(user)
      .withSession(previous.session())
      .withCsrfToken()
      .form({ code })
      .redirects(0)

  test('Bird texts the code and checks it', async ({ client, assert, cleanup }) => {
    const requests = fakeBird(cleanup, [
      { body: { id: 'vrf_1', status: 'pending' } },
      { body: { success: false, reason: 'incorrect_code' } },
      // Tried twice.
      { status: 503, body: { error: { name: 'ServiceUnavailable' } } },
      { status: 503, body: { error: { name: 'ServiceUnavailable' } } },
      { body: { success: true, reason: null } },
    ])
    const bob = await person('bob@example.com', 'Bob Babbage')
    let response = await requestCode(client, bob, '+1 415 555 0123')
    assert.equal(await SmsService.usedThisMonth(), 10)

    // Not a texted code, so it isn't Bird's business.
    response = await answer(client, bob, response, 'abcd-efgh')
    assert.lengthOf(requests, 1)
    // Wrong, then Bird is down: neither adds the number.
    for (const code of ['111111', '222222']) {
      response = await answer(client, bob, response, code)
      await bob.refresh()
      assert.isNull(bob.phone)
    }
    await answer(client, bob, response, '333333')
    await bob.refresh()
    assert.equal(bob.phone, BOB_PHONE)

    const to = { phone_number: BOB_PHONE }
    const base = 'https://us1.platform.bird.com/v1/verify/verifications'
    assert.deepEqual(requests[0], {
      url: base,
      authorization: 'Bearer bk_us1_test',
      body: { to, options: { channels: ['sms'], code_length: 6, language: 'en' } },
    })
    assert.equal(requests[4].url, `${base}/check`)
    assert.deepEqual(requests[4].body, { to, code: '333333' })
  })

  test('a refused text is not counted, and an ended code has to be sent again', async ({
    client,
    assert,
    cleanup,
  }) => {
    fakeBird(cleanup, [
      { status: 402, body: { error: { name: 'WalletInsufficientBalance' } } },
      { body: { id: 'vrf_1', status: 'pending' } },
      { status: 404, body: { error: { name: 'NotFound' } } },
    ])
    assert.isFalse(await text(BOB_PHONE, 'code'))
    assert.equal(await SmsService.usedThisMonth(), 0)

    const bob = await person('bob@example.com', 'Bob Babbage')
    const asked = await requestCode(client, bob, '+1 415 555 0123')
    const ended = await answer(client, bob, asked, '111111')
    assert.notExists(ended.session('phone.pending'))
    await bob.refresh()
    assert.isNull(bob.phone)
  })
})
