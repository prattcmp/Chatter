import { test } from '@japa/runner'
import User from '#models/user'
import {
  assertRedirect,
  fakeMagicLinks,
  givePassword,
  overrideConfig,
  resetDatabase,
} from '#tests/helpers'

/**
 * AUTH_ENABLED=true: the first step asks for an email and decides
 * between a password form, a login link and a signup link.
 */
test.group('Email entry', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('visitors are sent to the right step, which lists only configured providers', async ({
    client,
    assert,
    cleanup,
  }) => {
    cleanup(overrideConfig('chatter.auth.providers', ['google']))

    // Signed-out visitors are sent to the email page.
    assertRedirect(await client.get('/').redirects(0), '/chats')
    assertRedirect(await client.get('/chats').redirects(0), '/login')

    // Only the provider ids matter here; labels are display text.
    const entry = await client.get('/login').accept('json')
    const providers = entry.body().providers as { name: string }[]
    assert.deepEqual(
      providers.map((provider) => provider.name),
      ['google']
    )

    // The check-email page needs an email from the entry step.
    assertRedirect(await client.get('/auth/check-email').redirects(0), '/login')
    const withEmail = await client
      .get('/auth/check-email')
      .withSession({ 'auth.email': 'ada@example.com' })
      .accept('json')
    withEmail.assertBodyContains({ email: 'ada@example.com' })

    // Signed-in users are sent away from the entry page.
    const user = await User.create({ email: 'ada@example.com' })
    assertRedirect(await client.get('/login').loginAs(user).redirects(0), '/chats')
  })

  test('every email gets the same response, so accounts cannot be discovered', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    const enter = (email: string) =>
      client.post('/login').form({ email }).withCsrfToken().redirects(0)

    // An unknown email gets a signup link; no account exists until it is clicked.
    const signup = await enter('New@Example.com')
    assertRedirect(signup, '/auth/check-email')
    signup.assertSession('auth.email', 'new@example.com')
    assert.lengthOf(await User.all(), 0)

    await givePassword(await User.create({ email: 'password@example.com', fullName: 'P' }))
    await User.create({ email: 'passwordless@example.com', fullName: 'L' })
    // Identical outcome for an account with a password, without one, and none at all, and
    // for the default account, which never gets a link while auth is enabled.
    for (const email of [
      'password@example.com',
      'passwordless@example.com',
      'nobody@example.com',
      'default@chatter.local',
    ]) {
      assertRedirect(await enter(email), '/auth/check-email')
    }
    // An invalid email is rejected without sending anything.
    await enter('not-an-email')

    // Accounts get a login link; anyone else a signup link.
    assert.deepEqual(
      links.sent().map((mail) => [mail.email, mail.purpose]),
      [
        ['new@example.com', 'signup'],
        ['password@example.com', 'login'],
        ['passwordless@example.com', 'login'],
        ['nobody@example.com', 'signup'],
      ]
    )
  })
})
