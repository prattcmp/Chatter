import { test } from '@japa/runner'
import type { ApiClient, ApiResponse } from '@japa/api-client'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import User from '#models/user'
import { submit, api } from '#tests/api'
import {
  assertRedirect,
  changePasswordRequest,
  fakeMagicLinks,
  givePassword,
  recentlyConfirmed,
  redeemMagicLink,
  withSignIn,
} from '#tests/helpers'

/**
 * "Keep me signed in" on /login: a "stay signed in" token, so the session
 * outlives the 2-hour one. Off by default in browsers, on in the iOS app.
 */
test.group('Keep me signed in', (group) => {
  let links: ReturnType<typeof fakeMagicLinks>
  withSignIn(group)
  group.each.setup(() => {
    links = fakeMagicLinks()
    return () => links.restore()
  })

  test('the box on /login is kept for the sign-in, whichever way it ends', async ({ client }) => {
    const enter = (form: Record<string, string>) => submit(client, '/login', { form })

    const ticked = await enter({ email: 'ada@example.com', remember: '1' })
    assertRedirect(ticked, '/auth/check-email')
    ticked.assertSession('auth.remember', true)

    const unticked = await enter({ email: 'ada@example.com', remember: '0' })
    unticked.assertSession('auth.remember', false)

    // An older page without the box leaves the default.
    const older = await enter({ email: 'ada@example.com' })
    older.assertSessionMissing('auth.remember')
  })

  test('a browser stays signed in only when the box was ticked, and app state says so', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    // Ticked: a "stay signed in" token, and the choice is used up.
    await submit(client, '/login', { form: { email: ada.email!, remember: '1' } })
    const kept = await redeemMagicLink(client, links.lastPath()).withSession({
      'auth.remember': true,
    })
    assertRedirect(kept, '/chats')
    assert.ok(kept.cookie('remember_web')?.value)
    kept.assertSession('auth.remembered', true)
    kept.assertSessionMissing('auth.remember')
    assert.lengthOf(await User.rememberMeTokens.all(ada), 1)

    // Not ticked, or no choice at all: the ordinary 2-hour session.
    const choices: Record<string, boolean>[] = [{ 'auth.remember': false }, {}]
    for (const session of choices) {
      await submit(client, '/login', { form: { email: ada.email! } })
      const plain = await redeemMagicLink(client, links.lastPath()).withSession(session)
      assertRedirect(plain, '/chats')
      assert.notOk(plain.cookie('remember_web')?.value)
      plain.assertSession('auth.remembered', false)
    }

    // App state says whether this session stays signed in.
    const remembered = await api(client, ada)
      .get('/app-state')
      .withSession({ 'auth.remembered': true })
    assert.isTrue(remembered.body().remembered)

    const plain = await api(client, ada).get('/app-state')
    assert.isFalse(plain.body().remembered)

    const signedOut = await client.get('/app-state').accept('json')
    assert.isFalse(signedOut.body().remembered)
  })
})

/**
 * The token is replaced whenever it brings a lapsed session back. The device
 * may never hear of the new one, so the old one works until it has.
 */
test.group('Keep me signed in / a lapsed session', (group) => {
  withSignIn(group)

  type Jar = Record<string, string>
  const jarOf = (response: ApiResponse): Jar =>
    JSON.parse(response.header('x-chatter-session') ?? '{}')

  /** As the apps ask: with their cookies in a header. */
  const ask = (client: ApiClient, jar: Jar, path = '/app-state') =>
    client.get(path).header('x-chatter-session', JSON.stringify(jar)).accept('json')
  const whoIs = (response: ApiResponse): number | null => response.body().user?.id ?? null

  /** A device that ticked the box and was away for over 2 hours: only its token is left. */
  async function away(client: ApiClient, user: User): Promise<Jar> {
    const token = await User.rememberMeTokens.create(user, '90 days')
    const response = await client
      .get('/app-state')
      .withEncryptedCookie('remember_web', token.value!.release())
      .accept('json')
    const lines = ([] as string[]).concat(response.headers()['set-cookie'] ?? [])
    const line = lines.find((cookie) => cookie.startsWith('remember_web='))!
    return { remember_web: line.split(';')[0].slice('remember_web='.length) }
  }

  const lapsed = ({ remember_web: token }: Jar): Jar => ({ remember_web: token })
  const person = () => User.create({ email: 'ada@example.com', fullName: 'Ada' })

  test('requests that come back together all get in, and any of their replies can be kept', async ({
    client,
    assert,
  }) => {
    const ada = await person()
    const jar = await away(client, ada)

    const replies = await Promise.all(Array.from({ length: 5 }, () => ask(client, jar)))
    assert.deepEqual(replies.map(whoIs), Array(5).fill(ada.id))
    for (const reply of replies) {
      assert.equal(whoIs(await ask(client, jarOf(reply))), ada.id)
      assert.equal(whoIs(await ask(client, lapsed(jarOf(reply)))), ada.id)
    }
  })

  test('a reply that never arrives doesn’t sign the device out', async ({ client, assert }) => {
    const ada = await person()
    const jar = await away(client, ada)

    for (let lost = 0; lost < 3; lost++) await ask(client, jar)
    assert.equal(whoIs(await ask(client, jar)), ada.id)
  })

  test('nor does the realtime connection, whose reply can’t bring cookies', async ({
    client,
    assert,
  }) => {
    const ada = await person()
    const jar = await away(client, ada)

    const controller = new AbortController()
    const stream = await fetch(
      `http://${env.get('HOST')}:${env.get('PORT')}/__transmit/events?uid=${crypto.randomUUID()}`,
      {
        headers: { 'Accept': 'text/event-stream', 'x-chatter-session': JSON.stringify(jar) },
        signal: controller.signal,
      }
    )
    assert.equal(stream.status, 200)
    assert.isNull(stream.headers.get('x-chatter-session'))
    controller.abort()

    assert.equal(whoIs(await ask(client, jar)), ada.id)
  })

  /** Moves the moment a token was replaced to `ms` ago. */
  async function replacedAgo(ms: number) {
    await db
      .from('remember_me_tokens')
      .whereNotNull('replaced_at')
      .update({ replaced_at: new Date(Date.now() - ms) })
  }

  test('a replaced token that turns up again signs out both who have it', async ({
    client,
    assert,
  }) => {
    const ada = await person()
    const other = await away(client, ada)
    const stolen = await away(client, ada)

    // The thief comes first, and goes on with the session and token it got.
    const thief = jarOf(await ask(client, stolen))
    assert.equal(whoIs(await ask(client, thief)), ada.id)
    await replacedAgo(31_000)

    // Then the device itself: one of the two is a copy, and we can't tell which.
    const refused = await ask(client, stolen)
    assert.isNull(whoIs(refused))
    assert.notProperty(jarOf(refused), 'remember_web')
    for (const jar of [thief, lapsed(thief), stolen]) assert.isNull(whoIs(await ask(client, jar)))

    // Another device of the same person isn't part of it.
    assert.equal(whoIs(await ask(client, other)), ada.id)
  })

  test('the same when the device comes first: the copy signs both out', async ({
    client,
    assert,
  }) => {
    const ada = await person()
    const stolen = await away(client, ada)
    const device = jarOf(await ask(client, stolen))
    await ask(client, device)
    await replacedAgo(31_000)

    assert.isNull(whoIs(await ask(client, stolen)))
    assert.isNull(whoIs(await ask(client, device)))
  })

  test('requests on their way when the new token was first used still get in', async ({
    client,
    assert,
  }) => {
    const ada = await person()
    const jar = await away(client, ada)
    const device = jarOf(await ask(client, jar))
    await ask(client, device)
    await replacedAgo(25_000)

    assert.equal(whoIs(await ask(client, jar)), ada.id)
    assert.equal(whoIs(await ask(client, device)), ada.id)
  })

  test('back with the new token but without its session, the old one counts as replaced', async ({
    client,
    assert,
  }) => {
    const ada = await person()
    const jar = await away(client, ada)
    await ask(client, lapsed(jarOf(await ask(client, jar))))
    await replacedAgo(31_000)

    assert.isNull(whoIs(await ask(client, jar)))
  })

  test('a wrong secret, an expired token and a made-up one bring nothing back', async ({
    client,
    assert,
  }) => {
    const ada = await person()
    const token = await User.rememberMeTokens.create(ada, '90 days')
    const [id] = token.value!.release().split('.')
    const present = (value: string) =>
      client.get('/app-state').withEncryptedCookie('remember_web', value).accept('json')

    assert.isNull(whoIs(await present(`${id}.d3Jvbmc`)))
    assert.isNull(whoIs(await present('nonsense')))
    await db.from('remember_me_tokens').update({ expires_at: new Date(Date.now() - 1000) })
    assert.isNull(whoIs(await present(token.value!.release())))
    // A guess doesn't sign the real device out.
    await db.from('remember_me_tokens').update({ expires_at: new Date(Date.now() + 60_000) })
    assert.equal(whoIs(await present(token.value!.release())), ada.id)
  })

  test('signing out ends it on this device for good, and only there', async ({
    client,
    assert,
  }) => {
    const ada = await person()
    const jar = await away(client, ada)
    const other = await away(client, ada)
    const reply = await ask(client, jar)

    const out = await client
      .post('/logout')
      .header('x-chatter-session', JSON.stringify(jarOf(reply)))
      .header('x-csrf-token', reply.header('x-chatter-csrf')!)
      .accept('json')
    out.assertStatus(200)
    assert.notProperty(jarOf(out), 'remember_web')

    for (const old of [jar, jarOf(reply), lapsed(jarOf(reply))]) {
      assert.isNull(whoIs(await ask(client, old)))
    }
    assert.equal(whoIs(await ask(client, other)), ada.id)
  })

  test('changing the password ends every other device’s tokens, replaced or new', async ({
    client,
    assert,
  }) => {
    const ada = await givePassword(await person(), 'old-password')
    const jar = await away(client, ada)
    const device = jarOf(await ask(client, jar))

    const { session, body } = await changePasswordRequest(ada.email!, 'old-password', 'new')
    await submit(client, '/settings/security/password', {
      as: ada,
      session: recentlyConfirmed({ 'auth.session_version': 0, ...session }),
      json: body,
    })
    for (const old of [jar, device, lapsed(device)]) {
      assert.isNull(whoIs(await ask(client, old)))
    }
  })
})
