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

async function person(email: string, fullName: string, phone: string | null = null) {
  return User.create({ email, fullName, phone, emailVerifiedAt: DateTime.now() })
}

function fakeSms(cleanup: (fn: () => void) => void) {
  const sms = SmsService.fake()
  cleanup(sms.restore)
  return sms.sent
}

/** The 6-digit code in the newest text. */
function codeIn(sent: { body: string }[]) {
  return /\b(\d{6})\b/.exec(sent.at(-1)!.body)![1]
}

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

  test('normalizes numbers and needs the country code', ({ assert }) => {
    assert.equal(normalizePhone('+1 (415) 555-0123'), BOB_PHONE)
    assert.equal(normalizePhone('001 415 555 0123'), BOB_PHONE)
    assert.isNull(normalizePhone('415 555 0123'))
    assert.isNull(normalizePhone('+1 123'))
    // Only countries we can text.
    assert.equal(normalizePhone('+1 604 555 0123'), '+16045550123')
    assert.isNull(normalizePhone('+44 20 7946 0958'))
    assert.isTrue(isUnsupportedPhone('+44 20 7946 0958'))
  })

  test('accepts common formats without a country code, given a country', ({ assert }) => {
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
  })

  test("chat assumes the country of the visitor's IP, or the US", async ({ client, assert }) => {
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

  test('a number is saved only after the texted code comes back', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const bob = await person('bob@example.com', 'Bob Babbage')

    const asked = await requestCode(client, bob, '+1 415 555 0123')
    assert.equal(asked.header('location'), '/settings/phone')
    assert.lengthOf(sent, 1)
    assert.equal(sent[0].to, BOB_PHONE)
    const session = asked.session()
    await bob.refresh()
    assert.isNull(bob.phone)

    const wrong = await client
      .post('/settings/phone/verify')
      .loginAs(bob)
      .withSession(session)
      .withCsrfToken()
      .form({ code: codeIn(sent) === '000000' ? '111111' : '000000' })
      .redirects(0)
    wrong.assertStatus(302)
    await bob.refresh()
    assert.isNull(bob.phone)

    const right = await client
      .post('/settings/phone/verify')
      .loginAs(bob)
      .withSession(wrong.session())
      .withCsrfToken()
      .form({ code: codeIn(sent) })
      .redirects(0)
    right.assertStatus(302)
    assert.equal(right.header('location'), '/settings/security')
    await bob.refresh()
    assert.equal(bob.phone, BOB_PHONE)
  })

  test('five wrong codes and a new one is needed', async ({ client, assert, cleanup }) => {
    const sent = fakeSms(cleanup)
    const bob = await person('bob@example.com', 'Bob Babbage')
    const asked = await requestCode(client, bob, BOB_PHONE)
    let session = asked.session()
    const bad = codeIn(sent) === '000000' ? '111111' : '000000'

    for (let i = 0; i < 5; i++) {
      const response = await client
        .post('/settings/phone/verify')
        .loginAs(bob)
        .withSession(session)
        .withCsrfToken()
        .form({ code: bad })
        .redirects(0)
      session = response.session()
    }
    await client
      .post('/settings/phone/verify')
      .loginAs(bob)
      .withSession(session)
      .withCsrfToken()
      .form({ code: codeIn(sent) })
      .redirects(0)
    await bob.refresh()
    assert.isNull(bob.phone)
  })

  test('10-digit numbers count as US or Canadian, however they are punctuated', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const bob = await person('bob@example.com', 'Bob Babbage')
    // Three formats, staying within the 3-codes-a-day limit for one number.
    for (const typed of ['4155550123', '415-555-0123', '(415) 555 - 0123']) {
      await requestCode(client, bob, typed)
    }
    assert.deepEqual(
      sent.map((text) => text.to),
      [BOB_PHONE, BOB_PHONE, BOB_PHONE]
    )
  })

  test('numbers that are too short are refused, with nothing texted', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const bob = await person('bob@example.com', 'Bob Babbage')
    const response = await client
      .post('/settings/phone')
      .loginAs(bob)
      .withSession(recentlyConfirmed())
      .withCsrfToken()
      .header('referer', '/settings/phone')
      .form({ phone: '555 0123' })
      .redirects(0)
    response.assertStatus(302)
    response.assertFlashMessage('inputErrorsBag', {
      phone: ['Enter a 10-digit number, like (555) 123-4567.'],
    })
    assert.lengthOf(sent, 0)
  })

  test('one network gets 3 codes a day for a number, whichever account asks', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const ada = await person('ada@example.com', 'Ada Lovelace')
    const bob = await person('bob@example.com', 'Bob Babbage')
    await requestCode(client, ada, BOB_PHONE)
    await requestCode(client, ada, BOB_PHONE)
    await requestCode(client, bob, BOB_PHONE)
    await requestCode(client, bob, BOB_PHONE)
    assert.lengthOf(sent, 3)
  })

  test('verifying a number on another account moves it there, and tells them (M-C)', async ({
    assert,
  }) => {
    const { mails } = mail.fake()
    const old = await person('old@example.com', 'Previous Owner', BOB_PHONE)
    const bob = await person('bob@example.com', 'Bob Babbage')
    assert.isTrue(await PhoneService.assign(bob, BOB_PHONE))
    await old.refresh()
    await bob.refresh()
    assert.isNull(old.phone)
    assert.equal(bob.phone, BOB_PHONE)
    mails.assertQueued(PhoneMovedNotification, (notice) => notice.email === 'old@example.com')
    mail.restore()
  })

  test("a number that's another account's only way in stays there (M-C)", async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const old = await User.create({ phone: BOB_PHONE, fullName: 'Phone Only' })
    const bob = await person('bob@example.com', 'Bob Babbage')
    assert.isFalse(await PhoneService.assign(bob, BOB_PHONE))

    const asked = await client
      .post('/settings/phone')
      .loginAs(bob)
      .withSession(recentlyConfirmed())
      .form({ phone: BOB_PHONE })
      .withCsrfToken()
      .redirects(0)
    const verified = await client
      .post('/settings/phone/verify')
      .loginAs(bob)
      .withSession(asked.session())
      .form({ code: /\b(\d{6})\b/.exec(sent.at(-1)!.body)![1] })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(verified, '/settings/phone')
    await old.refresh()
    await bob.refresh()
    assert.equal(old.phone, BOB_PHONE)
    assert.isNull(bob.phone)
  })

  test('the number can be removed', async ({ client, assert }) => {
    const bob = await person('bob@example.com', 'Bob Babbage', BOB_PHONE)
    const response = await client
      .post('/settings/phone/remove')
      .loginAs(bob)
      .withSession(recentlyConfirmed())
      .withCsrfToken()
      .redirects(0)
    response.assertStatus(302)
    await bob.refresh()
    assert.isNull(bob.phone)
  })

  test("a session that hasn't just confirmed it's you can't change the number", async ({
    client,
    assert,
    cleanup,
  }) => {
    // A number signs in to the account, so a borrowed session mustn't add one.
    const sent = fakeSms(cleanup)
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

  test('adding or removing a number signs out other sessions', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const bob = await person('bob@example.com', 'Bob Babbage')
    const before = bob.sessionVersion ?? 0

    const asked = await requestCode(client, bob, BOB_PHONE)
    const right = await client
      .post('/settings/phone/verify')
      .loginAs(bob)
      .withSession(asked.session())
      .withCsrfToken()
      .form({ code: codeIn(sent) })
      .redirects(0)
    right.assertStatus(302)
    await bob.refresh()
    assert.equal(bob.phone, BOB_PHONE)
    assert.equal(bob.sessionVersion, before + 1)
    // This session stays signed in.
    assert.equal(right.session('auth.session_version'), before + 1)

    // A session from before the change was signed out.
    const stale = await client
      .post('/settings/phone/remove')
      .loginAs(bob)
      .withSession(recentlyConfirmed({ 'auth.session_version': before }))
      .withCsrfToken()
      .redirects(0)
    assert.equal(stale.header('location'), '/login')
    await bob.refresh()
    assert.equal(bob.phone, BOB_PHONE)

    await client
      .post('/settings/phone/remove')
      .loginAs(bob)
      .withSession(recentlyConfirmed({ 'auth.session_version': before + 1 }))
      .withCsrfToken()
      .redirects(0)
    await bob.refresh()
    assert.isNull(bob.phone)
    assert.equal(bob.sessionVersion, before + 2)
  })
})

test.group('Phone numbers / chatting by number', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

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

  test('a number with no account is never texted', async ({ client, assert, cleanup }) => {
    const sent = fakeSms(cleanup)
    const ada = await TestBrowser.open(client, await person('ada@example.com', 'Ada Lovelace'))
    const address = '+14155550199'
    await ada.chat.start([{ address, label: address }], null, 'hi')
    assert.lengthOf(await db.from('chat_invitations'), 1)
    assert.lengthOf(await db.from('invite_emails'), 0)
    assert.lengthOf(sent, 0)
  })

  test('verifying a number picks up chats already sent to it', async ({
    client,
    assert,
    cleanup,
  }) => {
    fakeSms(cleanup)
    const ada = await TestBrowser.open(client, await person('ada@example.com', 'Ada Lovelace'))
    const id = await ada.chat.start([{ address: BOB_PHONE, label: BOB_PHONE }], null, 'Join me!')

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

  test('stops at $5 a month, and Canadian texts count for more', async ({ assert, cleanup }) => {
    const sent = fakeSms(cleanup)
    await spend(4940)
    assert.isTrue(await text('+16045550123', 'signin'))
    assert.isFalse(await text('+16045550123', 'signin'))
    assert.isTrue(await text(BOB_PHONE, 'signin'))
    assert.isFalse(await text(BOB_PHONE, 'signin'))
    assert.lengthOf(sent, 2)
  })

  test('last month does not count', async ({ assert, cleanup }) => {
    fakeSms(cleanup)
    await spend(5000, DateTime.utc().startOf('month').minus({ minutes: 1 }))
    assert.isTrue(await text(BOB_PHONE, 'code'))
  })

  test('the end of the budget is kept for two-factor codes', async ({ assert, cleanup }) => {
    fakeSms(cleanup)
    await spend(3750)
    assert.isFalse(await text(BOB_PHONE, 'code'))
    assert.isFalse(await text(BOB_PHONE, 'login'))
    assert.isTrue(await text(BOB_PHONE, 'signin'))
  })

  test('nothing is texted to other countries', async ({ assert, cleanup }) => {
    const sent = fakeSms(cleanup)
    assert.isFalse(await text('+442079460958', 'code'))
    assert.lengthOf(sent, 0)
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
