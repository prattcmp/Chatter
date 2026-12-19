import { createHash } from 'node:crypto'
import { test } from '@japa/runner'
import User from '#models/user'
import {
  assertRedirect,
  fakeMagicLinks,
  overrideConfig,
  redeemMagicLink,
  resetDatabase,
} from '#tests/helpers'
import { completeOAuth, mockOAuthProviders } from '#tests/oauth'
import { NATIVE_ORIGIN } from '#services/client_request'
import type { ApiResponse } from '@japa/api-client'

const jarOf = (response: ApiResponse): Record<string, string> =>
  JSON.parse(response.header('x-chatter-session') ?? '{}')

const APP_UA = 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 ChatterApp/1'
const VERIFIER = 'a-verifier-that-never-leaves-the-webview-0123456789'
const challengeFor = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

/**
 * "Keep me signed in" on /login: a "stay signed in" token, so the session
 * outlives the 2-hour one. Off by default in browsers, on in the iOS app.
 */
test.group('Keep me signed in', (group) => {
  let links: ReturnType<typeof fakeMagicLinks>
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => {
    links = fakeMagicLinks()
    return () => links.restore()
  })

  test('the box on /login is kept for the sign-in, whichever way it ends', async ({ client }) => {
    const enter = (form: Record<string, string>) =>
      client.post('/login').form(form).withCsrfToken().redirects(0)

    const ticked = await enter({ email: 'ada@example.com', remember: '1' })
    assertRedirect(ticked, '/auth/check-email')
    ticked.assertSession('auth.remember', true)

    const unticked = await enter({ email: 'ada@example.com', remember: '0' })
    unticked.assertSession('auth.remember', false)

    // An older page without the box leaves the default.
    const older = await enter({ email: 'ada@example.com' })
    older.assertSessionMissing('auth.remember')
  })

  test('a browser stays signed in only when the box was ticked', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    // Ticked: a "stay signed in" token, and the choice is used up.
    await client
      .post('/login')
      .form({ email: ada.email!, remember: '1' })
      .withCsrfToken()
      .redirects(0)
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
      await client.post('/login').form({ email: ada.email! }).withCsrfToken().redirects(0)
      const plain = await redeemMagicLink(client, links.lastPath()).withSession(session)
      assertRedirect(plain, '/chats')
      assert.notOk(plain.cookie('remember_web')?.value)
      plain.assertSession('auth.remembered', false)
    }
  })

  test('app state says whether this session stays signed in', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })

    const remembered = await client
      .get('/app-state')
      .loginAs(ada)
      .withSession({ 'auth.remembered': true })
      .accept('json')
    assert.isTrue(remembered.body().remembered)

    const plain = await client.get('/app-state').loginAs(ada).accept('json')
    assert.isFalse(plain.body().remembered)

    const signedOut = await client.get('/app-state').accept('json')
    assert.isFalse(signedOut.body().remembered)
  })
})

test.group('Keep me signed in: iOS app', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => overrideConfig('chatter.auth.providers', ['google']))
  let providers: ReturnType<typeof mockOAuthProviders>
  group.each.setup(() => {
    providers = mockOAuthProviders()
    return () => providers.restore()
  })

  test('the app stays signed in unless the box was unticked', async ({ client, assert }) => {
    const ada = { sub: 'g-1', name: 'Ada', email: 'ada@example.com', email_verified: true }

    const handoff = async (remember?: string) => {
      const { response: sheet } = await completeOAuth(client, 'google', {
        appChallenge: challengeFor(VERIFIER),
      })
      const token = new URL(sheet.header('location') ?? '', 'http://localhost').searchParams.get(
        'token'
      )
      const first = await client
        .get('/app-state')
        .header('origin', NATIVE_ORIGIN)
        .header('x-chatter-session', '{}')
        .accept('json')
      const jar = jarOf(first)
      return client
        .post('/auth/app-handoff')
        .header('user-agent', APP_UA)
        .header('origin', NATIVE_ORIGIN)
        .header('x-chatter-session', JSON.stringify(jar))
        .header('x-xsrf-token', decodeURIComponent(jar['XSRF-TOKEN']))
        .json({ token, verifier: VERIFIER, ...(remember === undefined ? {} : { remember }) })
        .accept('json')
    }

    providers.google(ada)
    const unticked = await handoff('0')
    unticked.assertStatus(200)
    assert.notProperty(jarOf(unticked), 'remember_web')

    providers.google(ada)
    const ticked = await handoff('1')
    assert.property(jarOf(ticked), 'remember_web')

    // An older app build sends no choice: it stays signed in, as before.
    providers.google(ada)
    const older = await handoff()
    assert.property(jarOf(older), 'remember_web')
  })
})
