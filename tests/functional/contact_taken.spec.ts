import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import type { ApiResponse } from '@japa/api-client'
import ContactTakenNotification from '#mails/contact_taken_notification'
import User from '#models/user'
import { drainAfterResponse } from '#services/after_response'
import SmsService from '#services/sms_service'
import { api, submit } from '#tests/api'
import { fakeMagicLinks, overrideConfig, recentlyConfirmed, withSignIn } from '#tests/helpers'
import { fakeBird, fakeTexts, texts } from '#tests/sms'

/**
 * Adding an email or phone number that's on another account: whoever tries
 * can't tell, the email or number itself gets a notice, and limits keep both
 * trying and the notices rare.
 */

const TAKEN_PHONE = '+14155550123'
const FREE_PHONE = '+14155550199'
const TAKEN_EMAIL = 'taken@example.com'
const FREE_EMAIL = 'fresh@example.com'
const HOUR = 60 * 60

const notice = (kind: string) =>
  `An attempt was made to add this ${kind} to another account, but it is already attached to an account. ` +
  `If this was you, remove this ${kind} or delete the account associated with it and try again. ` +
  `If this wasn't you, no action is needed.`

const person = (email: string, phone: string | null = null) =>
  User.create({ email, phone, fullName: 'Ada Lovelace', emailVerifiedAt: DateTime.now() })

const phoneOnly = (phone: string) => User.create({ phone, email: null, fullName: 'Ada Lovelace' })

type From = { ip?: string; session?: Record<string, any> }

async function add(
  client: any,
  user: User,
  form: { email: string } | { phone: string },
  { ip = '203.0.113.1', session = {} }: From = {}
): Promise<ApiResponse> {
  const path = 'email' in form ? '/settings/sign-in-email' : '/settings/phone'
  const response = await submit(client, path, {
    as: user,
    session: recentlyConfirmed(session),
    form,
  })
    .header('referer', path)
    .header('x-forwarded-for', ip)
  await drainAfterResponse()
  return response
}

/** Everything about a response that whoever asked can see, with `value` left out. */
const seen = (response: ApiResponse, value: string) =>
  JSON.stringify([
    response.status(),
    response.header('location'),
    response.flashMessages(),
  ]).replaceAll(value, 'VALUE')

/** Moves every limit `seconds` closer to its end. */
const pass = (seconds: number) => db.from('rate_limits').decrement('expire', seconds * 1000)

const notices = () => texts.sent.filter((text) => text.body === notice('phone number'))

test.group('Taken contacts / phone numbers', (group) => {
  withSignIn(group)
  group.each.setup(fakeTexts)

  test('a taken number looks like a free one from asking to the last wrong code', async ({
    client,
    assert,
  }) => {
    await person(TAKEN_EMAIL, TAKEN_PHONE)
    const walk = async (user: User, phone: string, shown: string) => {
      const steps = []
      let response = await add(client, user, { phone })
      steps.push(seen(response, phone))
      const page = await api(client, user)
        .get('/settings/phone')
        .withSession({ ...recentlyConfirmed(), ...response.session() })
      steps.push(JSON.stringify(page.body()).replaceAll(shown, 'VALUE'))
      assert.include(steps.at(-1), '"pendingPhone":"VALUE"')
      const code = texts.wrongCode
      for (let i = 0; i < 6; i++) {
        response = await submit(client, '/settings/phone/verify', {
          as: user,
          session: { ...recentlyConfirmed(), ...response.session() },
          form: { code },
        }).header('referer', '/settings/phone')
        steps.push(seen(response, phone))
      }
      return steps
    }
    const taken = await walk(await person('a@example.com'), TAKEN_PHONE, '+1 415 555 0123')
    const free = await walk(await person('b@example.com'), FREE_PHONE, '+1 415 555 0199')
    assert.deepEqual(taken, free)
  })

  test('the number gets the notice once a day, and three times in 30 days', async ({
    client,
    assert,
  }) => {
    await person(TAKEN_EMAIL, TAKEN_PHONE)
    const mallory = await person('mallory@example.com')

    await add(client, mallory, { phone: FREE_PHONE })
    assert.lengthOf(notices(), 0)

    await add(client, mallory, { phone: TAKEN_PHONE })
    await add(client, mallory, { phone: TAKEN_PHONE }, { ip: '203.0.113.2' })
    assert.deepEqual(notices(), [{ to: TAKEN_PHONE, body: notice('phone number') }])
    // Whoever has it is texted a code either way.
    assert.lengthOf(texts.codes, 3)

    for (let day = 0; day < 5; day++) {
      await pass(24 * HOUR + 1)
      await add(client, mallory, { phone: TAKEN_PHONE })
    }
    assert.lengthOf(notices(), 3)
  })

  test('setting up texted codes tells the number only if it would also be added', async ({
    client,
    assert,
  }) => {
    await person(TAKEN_EMAIL, TAKEN_PHONE)
    const bob = await person('bob@example.com')
    const setUp = async (form: Record<string, string>) => {
      await submit(client, '/settings/security/two-factor/sms', {
        as: bob,
        session: recentlyConfirmed(),
        form: { phone: TAKEN_PHONE, ...form },
      })
      await drainAfterResponse()
    }
    await setUp({})
    assert.lengthOf(notices(), 0)
    await setUp({ shareForMessaging: 'true' })
    assert.lengthOf(notices(), 1)
  })
})

test.group('Taken contacts / Bird', (group) => {
  withSignIn(group)

  test("through Bird, the notice needs our own number, and never uses up the codes' budget", async ({
    client,
    assert,
    cleanup,
  }) => {
    const requests: { url: string; body: any }[] = []
    fakeBird(cleanup, ({ url, body }) => {
      requests.push({ url, body })
      return { body: { id: 'msg_1', status: 'pending' } }
    })
    await person(TAKEN_EMAIL, TAKEN_PHONE)
    const bob = await person('bob@example.com')
    const sms = () => requests.filter(({ url }) => url.endsWith('/v1/sms/messages'))

    await add(client, bob, { phone: TAKEN_PHONE })
    assert.lengthOf(requests, 1)
    assert.lengthOf(sms(), 0)

    cleanup(overrideConfig('chatter.sms.from', '+15555550100'))
    await add(client, bob, { phone: TAKEN_PHONE })
    assert.deepEqual(
      sms().map(({ body }) => body),
      [
        {
          from: '+15555550100',
          to: TAKEN_PHONE,
          text: notice('phone number'),
          category: 'service',
        },
      ]
    )
    // Two codes, and a notice of two segments.
    assert.equal(await SmsService.usedThisMonth(), 40)

    // Past half the budget, codes still go out and notices don't.
    await db.table('sms_usage').insert({
      country: 'US',
      purpose: 'code',
      units: 2450,
      sent_at: DateTime.utc().toSQL(),
    })
    assert.isFalse(await SmsService.sendNotice(TAKEN_PHONE, notice('phone number')))
    assert.isTrue(await SmsService.sendCode(TAKEN_PHONE, '123456', 'code'))
  })
})

test.group('Taken contacts / emails', (group) => {
  withSignIn(group)
  let links: ReturnType<typeof fakeMagicLinks>
  group.each.setup(() => {
    links = fakeMagicLinks()
    return () => links.restore()
  })
  const told = () =>
    links.mails.sent((m) => m instanceof ContactTakenNotification) as ContactTakenNotification[]

  test('a taken email looks like a free one, and gets the notice instead of a link', async ({
    client,
    assert,
  }) => {
    const owner = await person(TAKEN_EMAIL)
    const walk = async (user: User, email: string) => {
      const steps = []
      for (let i = 0; i < 2; i++) {
        const response = await add(client, user, { email })
        steps.push(seen(response, email))
        const page = await api(client, user)
          .get('/settings/sign-in-email')
          .withSession({ ...recentlyConfirmed(), ...response.session() })
        const { pendingEmail, resendIn } = page.body() as any
        assert.equal(pendingEmail, email)
        assert.isAbove(resendIn, 50)
      }
      return steps
    }
    const taken = await walk(await phoneOnly(TAKEN_PHONE), TAKEN_EMAIL)
    assert.lengthOf(links.sent(), 0)
    assert.lengthOf(await db.from('auth_tokens'), 0)
    assert.lengthOf(told(), 1)
    assert.equal(told()[0].email, TAKEN_EMAIL)
    assert.equal(told()[0].notice.join(' '), notice('email'))

    const free = await walk(await phoneOnly(FREE_PHONE), FREE_EMAIL)
    assert.deepEqual(taken, free)
    assert.lengthOf(links.sent(), 1)
    assert.lengthOf(told(), 1)

    await owner.refresh()
    assert.equal(owner.email, TAKEN_EMAIL)
  })

  test("a sign-in link someone just asked for doesn't show in the countdown", async ({
    client,
    assert,
  }) => {
    await person(TAKEN_EMAIL)
    const mallory = await person('mallory@example.com')
    await submit(client, '/login', { form: { email: TAKEN_EMAIL } })
    await pass(30)
    const asked = await add(client, mallory, { email: TAKEN_EMAIL })
    const page = await api(client, mallory)
      .get('/settings/sign-in-email')
      .withSession({ ...recentlyConfirmed(), ...asked.session() })
    assert.isAbove((page.body() as any).resendIn, 50)
  })

  test('the email itself says what happened, in both its parts', async ({ assert }) => {
    mail.restore()
    const message = new ContactTakenNotification(TAKEN_EMAIL, [`It isn't "you"`, 'Second line.'])
    await message.buildWithContents()
    const { html, text } = message.message.toJSON().message as any
    assert.include(text, `It isn't "you"\n\nSecond line.`)
    assert.include(html, 'Second line.')
  })
})

test.group('Taken contacts / limits', (group) => {
  withSignIn(group)
  group.each.setup(fakeTexts)
  let links: ReturnType<typeof fakeMagicLinks>
  group.each.setup(() => {
    links = fakeMagicLinks()
    return () => links.restore()
  })

  test('an account asks 5 times an hour and 10 a day, emails and numbers together', async ({
    client,
    assert,
  }) => {
    const mallory = await person('mallory@example.com')
    let asked = 0
    // From another network each time, so only the account's own limit counts.
    const next = async () => {
      const i = asked++
      const form = i % 2 ? { email: `p${i}@example.com` } : { phone: `+141555501${10 + i}` }
      const response = await add(client, mallory, form, { ip: `198.51.100.${i}` })
      return response.status()
    }
    for (let i = 0; i < 5; i++) assert.equal(await next(), 302)
    assert.equal(await next(), 429)
    await pass(HOUR + 1)
    for (let i = 0; i < 5; i++) assert.equal(await next(), 302)
    await pass(HOUR + 1)
    assert.equal(await next(), 429)
    assert.lengthOf([...links.sent(), ...texts.sent], 10)
  })

  test('a network asks 20 times a day, however many accounts it has', async ({
    client,
    assert,
  }) => {
    const answers = []
    for (let i = 0; i < 21; i++) {
      const user = await person(`account${i}@example.com`)
      const response = await add(client, user, { email: `p${i}@example.com` })
      answers.push(response.status())
      await pass(10 * 60)
    }
    assert.deepEqual(answers, [...Array.from({ length: 20 }, () => 302), 429])
  })

  test('one email can be asked for 3 times a day from a network and 6 in all, taken or not', async ({
    client,
    assert,
  }) => {
    await person(TAKEN_EMAIL)
    const walk = async (email: string, network: number) => {
      const steps = []
      for (let i = 0; i < 9; i++) {
        const user = await person(`${network}-${i}@example.com`)
        // Four from the first network, then others.
        const ip = `198.51.100.${network + (i < 4 ? 0 : i)}`
        steps.push(seen(await add(client, user, { email }, { ip }), email))
        await pass(61)
      }
      return steps
    }
    const taken = await walk(TAKEN_EMAIL, 100)
    const free = await walk(FREE_EMAIL, 200)
    assert.deepEqual(taken, free)
    assert.deepEqual(
      free.map((step) => step.includes('Too many links')),
      // The refused 4th didn't count toward the 6.
      [false, false, false, true, false, false, false, true, true]
    )
    assert.lengthOf(links.sent(), 6)
  })
})
