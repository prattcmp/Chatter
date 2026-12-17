import { test } from '@japa/runner'
import { Secret } from '@adonisjs/core/helpers'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import User from '#models/user'
import SmsService from '#services/sms_service'
import { assertRedirect, overrideConfig, recentlyConfirmed, resetDatabase } from '#tests/helpers'

/**
 * Anyone can type anyone's number on /login. That must not use up the
 * owner's own texts, or end the code they're about to enter.
 */

const PHONE = '+14155550123'
const MINUTE = 60
const HOUR = 60 * MINUTE

function fakeSms(cleanup: (fn: () => void) => void) {
  const sms = SmsService.fake()
  cleanup(sms.restore)
  return sms.sent
}

type From = { ip?: string; known?: string; session?: Record<string, any>; phone?: string }

/** Asks for a code on /login. `known`: the number this device remembers. */
function ask(client: any, { ip = '203.0.113.1', known, session = {}, phone = PHONE }: From = {}) {
  const request = client
    .post('/login/phone')
    .header('x-forwarded-for', ip)
    .withSession(session)
    .form({ phone })
    .withCsrfToken()
    .redirects(0)
  return known ? request.withEncryptedCookie('known_phone', known) : request
}

/** Moves every limit `seconds` closer to its end (and drops the per-IP one across numbers). */
async function pass(seconds: number) {
  await db.from('rate_limits').where('key', 'like', '%magic_link_ip%').delete()
  await db.from('rate_limits').decrement('expire', seconds * 1000)
}

const refusal = (response: any) => String(response.flashMessages().inputErrorsBag?.phone)

test.group('Phone lockout', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('on a known device, each code makes the wait for the next one longer', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    for (const [i, minutes] of [1, 2, 5, 10, 60, 60, 60, 60, 60, 24 * 60].entries()) {
      assertRedirect(await ask(client, { known: PHONE }), '/login/code')
      assert.lengthOf(sent, i + 1)
      // Too soon: nothing sent, and the wait doesn't grow.
      await pass(minutes * MINUTE - 30)
      assert.match(refusal(await ask(client, { known: PHONE })), /Try again in \d+ seconds\.$/)
      assert.lengthOf(sent, i + 1)
      await pass(31)
    }
    // A day after the 10th, it starts over.
    assertRedirect(await ask(client, { known: PHONE }), '/login/code')
    assert.match(refusal(await ask(client, { known: PHONE })), /(1 minute|\d\d seconds)\.$/)
  })

  test('on a new device, the 5th code waits for an hour after the 1st', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    for (const minutes of [1, 2, 5, 10]) {
      assertRedirect(await ask(client), '/login/code')
      await pass(minutes * MINUTE + 1)
    }
    assert.match(refusal(await ask(client)), /4[12] minutes\.$/)
    assert.lengthOf(sent, 4)
    await pass(42 * MINUTE)
    // The refusal wasn't counted as a code: this is the 5th.
    assertRedirect(await ask(client), '/login/code')
    assert.match(refusal(await ask(client)), /(1 hour|60 minutes)\.$/)
  })

  test('strangers share 4 texts an hour; known devices and two-factor have their own', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada', phone: PHONE })
    ada.twoFactorPhone = PHONE
    await ada.save()
    const mallory = await User.create({ email: 'mallory@example.com', fullName: 'Mallory' })

    // Over IPv4, IPv6 and from Settings.
    await ask(client, { ip: '203.0.113.1' })
    await ask(client, { ip: '203.0.113.2' })
    await ask(client, { ip: '2001:db8:1:1::1' })
    await client
      .post('/settings/phone')
      .loginAs(mallory)
      .withSession(recentlyConfirmed())
      .form({ phone: PHONE })
      .withCsrfToken()
      .redirects(0)
    assert.lengthOf(sent, 4)
    assert.match(refusal(await ask(client, { ip: '203.0.113.9' })), /Try again in/)
    assert.lengthOf(sent, 4)

    assertRedirect(await ask(client, { known: PHONE }), '/login/code')
    assert.lengthOf(sent, 5)
    await client
      .post('/login/verify/text')
      .withSession({
        'auth.pending': {
          userId: ada.id,
          redirectRoute: 'chats',
          expiresAt: DateTime.now().plus({ minutes: 10 }).toISO(),
        },
      })
      .withCsrfToken()
      .redirects(0)
    assert.lengthOf(sent, 6)
  })

  test("one connection can't use up a number's day, even over IPv4 and IPv6", async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    const mallory = await User.create({ email: 'mallory@example.com', fullName: 'Mallory' })
    // Asks every way it can, every 10 minutes, for most of a day.
    for (let i = 0; i < 23 * 6; i++) {
      for (const ip of ['203.0.113.1', '2001:db8:1:1::1']) {
        await ask(client, { ip })
        await client
          .post('/settings/phone')
          .header('x-forwarded-for', ip)
          .loginAs(mallory)
          .withSession(recentlyConfirmed())
          .form({ phone: PHONE })
          .withCsrfToken()
          .redirects(0)
      }
      await pass(10 * MINUTE)
    }
    assert.isAtMost(sent.length, 26)
    await pass(30 * MINUTE)
    assertRedirect(await ask(client, { ip: '198.51.100.1' }), '/login/code')
  }).timeout(30_000)

  test('limits are the same whether or not the number has an account, up to 30 a day', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    await User.create({ email: 'ada@example.com', phone: PHONE })
    const answers = async (phone: string) => {
      const seen = []
      for (let i = 0; i < 6; i++) {
        const response = await ask(client, { ip: `198.51.100.${i}`, phone })
        seen.push([response.status(), response.header('location'), refusal(response)])
      }
      return seen
    }
    const [known, unknown] = [await answers(PHONE), await answers('+14155550199')]
    const rounded = (seen: any[]) => JSON.stringify(seen).replace(/59 minutes|1 hour/g, 'an hour')
    assert.equal(rounded(known), rounded(unknown))

    // A third number, so the texts above don't count: strangers get at most 30 a day.
    const daily = '+14155550188'
    const before = sent.length
    for (let i = 0; i < 32; i++) {
      await ask(client, { ip: `198.51.100.${i}`, phone: daily })
      if (i % 4 === 3) await pass(HOUR + 1)
    }
    assert.equal(sent.length - before, 30)
    const refused = await ask(client, { ip: '203.0.113.9', phone: daily })
    assert.match(refusal(refused), /Try again in 1\d hours\.$/)
    assertRedirect(await ask(client, { known: daily, phone: daily }), '/login/code')
  })

  test('one IPv6 network is one visitor; only a proven number is known, past sign-out', async ({
    client,
    assert,
    cleanup,
  }) => {
    const sent = fakeSms(cleanup)
    // Addresses in one IPv6 network count as one visitor.
    await ask(client, { ip: '2001:db8:1:1::1' })
    await ask(client, { ip: '2001:db8:1:1:ffff::2' })
    assert.lengthOf(sent, 1)
    await ask(client, { ip: '2001:db8:1:2::1' })
    assert.lengthOf(sent, 2)
    // That and two more use up strangers' 4 texts for the hour.
    for (let i = 0; i < 2; i++) await ask(client, { ip: `198.51.100.${i}` })

    // Another number's cookie, or one we didn't encrypt.
    assert.match(refusal(await ask(client, { known: '+14155550199' })), /Try again in/)
    const forged = await ask(client).withPlainCookie('known_phone', PHONE)
    assert.match(refusal(forged), /Try again in/)
    assert.lengthOf(sent, 4)

    await pass(HOUR + 1)
    const asked = await ask(client)
    assert.notExists(asked.cookie('known_phone'))
    const signedIn = await client
      .post('/login/code')
      .withSession(asked.session())
      .form({ code: /\b(\d{6})\b/.exec(sent.at(-1)!.body)![1] })
      .withCsrfToken()
      .redirects(0)
    assert.equal(signedIn.cookie('known_phone')?.value, PHONE)

    const user = await User.findByOrFail('phone', PHONE)
    const out = await client.post('/logout').loginAs(user).withCsrfToken().redirects(0)
    assert.equal(out.cookie('known_phone')?.value, PHONE)
  })

  test("a stranger's guesses don't reach Bird while the owner's code is out", async ({
    client,
    assert,
    cleanup,
  }) => {
    cleanup(overrideConfig('chatter.sms.driver', 'bird'))
    cleanup(overrideConfig('chatter.sms.birdApiKey', new Secret('bk_us1_test')))
    const real = globalThis.fetch
    cleanup(() => {
      globalThis.fetch = real
    })
    const checked: string[] = []
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init)
      const { hostname, pathname } = new URL(request.url)
      if (hostname === 'localhost') return real(request)
      if (!hostname.endsWith('.bird.com')) throw new Error(`Unexpected request to ${hostname}`)
      if (!pathname.endsWith('/check')) return Response.json({ id: 'vrf_1', status: 'pending' })
      const { code } = (await request.json()) as { code: string }
      checked.push(code)
      const success = code === '333333'
      return Response.json({ success, reason: success ? null : 'incorrect_code' })
    }
    const enter = (session: any, code: string) =>
      client.post('/login/code').withSession(session).form({ code }).withCsrfToken().redirects(0)

    const stranger = await ask(client)
    const guessed = await enter(stranger.session(), '111111')
    assert.deepEqual(checked, ['111111'])

    const owner = await ask(client, { known: PHONE })
    const held = await enter(guessed.session(), '222222')
    assert.deepEqual(checked, ['111111'])
    // The same answer as any wrong code.
    assert.deepEqual(held.flashMessages().inputErrorsBag, guessed.flashMessages().inputErrorsBag)

    assertRedirect(await enter(owner.session(), '333333'), '/start')
    // The owner is in. The stranger's old request was never theirs to finish
    // (L-B), but a new one is checked again.
    await enter(held.session(), '444444')
    assert.deepEqual(checked, ['111111', '333333'])
    await pass(24 * 60 * MINUTE)
    const again = await ask(client, { ip: '203.0.113.2' })
    assertRedirect(again, '/login/code')
    await enter(again.session(), '555555')
    assert.deepEqual(checked, ['111111', '333333', '555555'])
  })
})
