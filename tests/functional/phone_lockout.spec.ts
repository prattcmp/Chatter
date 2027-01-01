import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import User from '#models/user'
import { submit } from '#tests/api'
import { assertRedirect, recentlyConfirmed, withSignIn } from '#tests/helpers'
import { fakeBird, fakeTexts, texts } from '#tests/sms'

/**
 * Anyone can type anyone's number on /login. That must not use up the
 * owner's own texts, or end the code they're about to enter.
 */

const PHONE = '+14155550123'
const MINUTE = 60
const HOUR = 60 * MINUTE

type From = { ip?: string; known?: string; session?: Record<string, any>; phone?: string }

/** Asks for a code on /login. `known`: the number this device remembers. */
function ask(client: any, { ip = '203.0.113.1', known, session = {}, phone = PHONE }: From = {}) {
  const request = submit(client, '/login/phone', { session, form: { phone } }).header(
    'x-forwarded-for',
    ip
  )
  return known ? request.withEncryptedCookie('known_phone', known) : request
}

/** Moves every limit `seconds` closer to its end (and drops the per-IP one across numbers). */
async function pass(seconds: number) {
  await db.from('rate_limits').where('key', 'like', '%magic_link_ip%').delete()
  await db.from('rate_limits').decrement('expire', seconds * 1000)
}

const refusal = (response: any) => String(response.flashMessages().inputErrorsBag?.phone)

test.group('Phone lockout', (group) => {
  withSignIn(group)
  group.each.setup(fakeTexts)

  test('on a known device, each code makes the wait for the next one longer', async ({
    client,
    assert,
  }) => {
    for (const [i, minutes] of [1, 2, 5, 10, 60, 60, 60, 60, 60, 24 * 60].entries()) {
      assertRedirect(await ask(client, { known: PHONE }), '/login/code')
      assert.lengthOf(texts.sent, i + 1)
      // Too soon: nothing sent, and the wait doesn't grow.
      await pass(minutes * MINUTE - 30)
      assert.match(refusal(await ask(client, { known: PHONE })), /Try again in \d+ seconds\.$/)
      assert.lengthOf(texts.sent, i + 1)
      await pass(31)
    }
    // A day after the 10th, it starts over.
    assertRedirect(await ask(client, { known: PHONE }), '/login/code')
    assert.match(refusal(await ask(client, { known: PHONE })), /(1 minute|\d\d seconds)\.$/)
  })

  test('on a new device, the 5th code waits for an hour after the 1st', async ({
    client,
    assert,
  }) => {
    for (const minutes of [1, 2, 5, 10]) {
      assertRedirect(await ask(client), '/login/code')
      await pass(minutes * MINUTE + 1)
    }
    assert.match(refusal(await ask(client)), /4[12] minutes\.$/)
    assert.lengthOf(texts.sent, 4)
    await pass(42 * MINUTE)
    // The refusal wasn't counted as a code: this is the 5th.
    assertRedirect(await ask(client), '/login/code')
    assert.match(refusal(await ask(client)), /(1 hour|60 minutes)\.$/)
  })

  test('strangers share 4 texts an hour; known devices and two-factor have their own', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada', phone: PHONE })
    ada.twoFactorPhone = PHONE
    await ada.save()
    const mallory = await User.create({ email: 'mallory@example.com', fullName: 'Mallory' })

    // Over IPv4, IPv6 and from Settings.
    await ask(client, { ip: '203.0.113.1' })
    await ask(client, { ip: '203.0.113.2' })
    await ask(client, { ip: '2001:db8:1:1::1' })
    await submit(client, '/settings/phone', {
      as: mallory,
      session: recentlyConfirmed(),
      form: { phone: PHONE },
    })
    assert.lengthOf(texts.codes, 4)
    assert.match(refusal(await ask(client, { ip: '203.0.113.9' })), /Try again in/)
    assert.lengthOf(texts.codes, 4)

    assertRedirect(await ask(client, { known: PHONE }), '/login/code')
    assert.lengthOf(texts.codes, 5)
    await submit(client, '/login/verify/text', {
      session: {
        'auth.pending': {
          userId: ada.id,
          redirectRoute: 'chats',
          expiresAt: DateTime.now().plus({ minutes: 10 }).toISO(),
        },
      },
    })
    assert.lengthOf(texts.codes, 6)
  })

  test("one connection can't use up a number's day, even over IPv4 and IPv6", async ({
    client,
    assert,
  }) => {
    const mallory = await User.create({ email: 'mallory@example.com', fullName: 'Mallory' })
    // Asks every way it can, every 10 minutes, for most of a day.
    for (let i = 0; i < 23 * 6; i++) {
      for (const ip of ['203.0.113.1', '2001:db8:1:1::1']) {
        await ask(client, { ip })
        await submit(client, '/settings/phone', {
          as: mallory,
          session: recentlyConfirmed(),
          form: { phone: PHONE },
        }).header('x-forwarded-for', ip)
      }
      await pass(10 * MINUTE)
    }
    assert.isAtMost(texts.sent.length, 26)
    await pass(30 * MINUTE)
    assertRedirect(await ask(client, { ip: '198.51.100.1' }), '/login/code')
  })

  test('limits are the same whether or not the number has an account, up to 30 a day', async ({
    client,
    assert,
  }) => {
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
    const before = texts.sent.length
    for (let i = 0; i < 32; i++) {
      await ask(client, { ip: `198.51.100.${i}`, phone: daily })
      if (i % 4 === 3) await pass(HOUR + 1)
    }
    assert.equal(texts.sent.length - before, 30)
    const refused = await ask(client, { ip: '203.0.113.9', phone: daily })
    assert.match(refusal(refused), /Try again in 1\d hours\.$/)
    assertRedirect(await ask(client, { known: daily, phone: daily }), '/login/code')
  })

  test('one IPv6 network is one visitor; only a proven number is known, past sign-out', async ({
    client,
    assert,
  }) => {
    // Addresses in one IPv6 network count as one visitor.
    await ask(client, { ip: '2001:db8:1:1::1' })
    await ask(client, { ip: '2001:db8:1:1:ffff::2' })
    assert.lengthOf(texts.sent, 1)
    await ask(client, { ip: '2001:db8:1:2::1' })
    assert.lengthOf(texts.sent, 2)
    // That and two more use up strangers' 4 texts for the hour.
    for (let i = 0; i < 2; i++) await ask(client, { ip: `198.51.100.${i}` })

    // Another number's cookie, or one we didn't encrypt.
    assert.match(refusal(await ask(client, { known: '+14155550199' })), /Try again in/)
    const forged = await ask(client).withPlainCookie('known_phone', PHONE)
    assert.match(refusal(forged), /Try again in/)
    assert.lengthOf(texts.sent, 4)

    await pass(HOUR + 1)
    const asked = await ask(client)
    assert.notExists(asked.cookie('known_phone'))
    const signedIn = await submit(client, '/login/code', {
      session: asked.session(),
      form: { code: texts.code },
    })
    assert.equal(signedIn.cookie('known_phone')?.value, PHONE)

    const user = await User.findByOrFail('phone', PHONE)
    const out = await submit(client, '/logout', { as: user })
    assert.equal(out.cookie('known_phone')?.value, PHONE)
  })
})

test.group('Phone lockout / Bird', (group) => {
  withSignIn(group)

  test("a stranger's guesses don't reach Bird while the owner's code is out", async ({
    client,
    assert,
    cleanup,
  }) => {
    const checked: string[] = []
    fakeBird(cleanup, ({ url, body }) => {
      if (!url.endsWith('/check')) return { body: { id: 'vrf_1', status: 'pending' } }
      checked.push(body.code)
      const success = body.code === '333333'
      return { body: { success, reason: success ? null : 'incorrect_code' } }
    })
    const enter = (session: any, code: string) =>
      submit(client, '/login/code', { session, form: { code } })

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
