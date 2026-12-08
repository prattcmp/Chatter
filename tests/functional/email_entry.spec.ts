import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import { assertRedirect, fakeMagicLinks, givePassword, overrideConfig } from '#tests/helpers'

/**
 * AUTH_ENABLED=true: the first step asks for an email and decides
 * between a password form, a login link and a signup link.
 */
test.group('Email entry', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('signed-out visitors are sent to the email page', async ({ client }) => {
    assertRedirect(await client.get('/').redirects(0), '/chats')

    const response = await client.get('/chats').redirects(0)
    assertRedirect(response, '/login')
  })

  test('lists only configured social providers', async ({ client, assert, cleanup }) => {
    cleanup(overrideConfig('chatter.auth.providers', ['google']))

    const response = await client.get('/login').withInertia()
    response.assertInertiaComponent('auth/login')
    // Only the provider ids matter here; labels are display text.
    const providers = response.body().props.providers as { name: string }[]
    assert.deepEqual(
      providers.map((provider) => provider.name),
      ['google']
    )
  })

  test('an unknown email gets a signup link', async ({ client, assert, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    const response = await client
      .post('/login')
      .form({ email: 'New@Example.com' })
      .withCsrfToken()
      .redirects(0)

    assertRedirect(response, '/auth/check-email')
    response.assertSession('auth.email', 'new@example.com')
    assert.equal(links.sent()[0].purpose, 'signup')
    // No account exists until the link is clicked.
    assert.lengthOf(await User.all(), 0)
  })

  test('a passwordless account gets a login link', async ({ client, assert, cleanup }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await User.create({ email: 'ada@example.com' })

    const response = await client
      .post('/login')
      .form({ email: 'ada@example.com' })
      .withCsrfToken()
      .redirects(0)

    assertRedirect(response, '/auth/check-email')
    assert.equal(links.sent()[0].purpose, 'login')
  })

  test('every email gets the same response, so accounts cannot be discovered', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)
    await givePassword(await User.create({ email: 'password@example.com', fullName: 'P' }))
    await User.create({ email: 'passwordless@example.com', fullName: 'L' })

    const emails = ['password@example.com', 'passwordless@example.com', 'nobody@example.com']
    const responses = []
    for (const email of emails) {
      responses.push(await client.post('/login').form({ email }).withCsrfToken().redirects(0))
    }

    // Identical outcome for an account with a password, without one, and none at all.
    for (const response of responses) {
      assertRedirect(response, '/auth/check-email')
    }
    assert.deepEqual(
      links.sent().map((mail) => mail.email),
      emails
    )
  })

  test('the default account never gets a link while auth is enabled', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    const response = await client
      .post('/login')
      .form({ email: 'default@chatter.local' })
      .withCsrfToken()
      .redirects(0)

    // Same response as any other email, but nothing is sent.
    assertRedirect(response, '/auth/check-email')
    assert.lengthOf(links.sent(), 0)
  })

  test('an invalid email is rejected without sending anything', async ({
    client,
    assert,
    cleanup,
  }) => {
    const links = fakeMagicLinks()
    cleanup(links.restore)

    await client.post('/login').form({ email: 'not-an-email' }).withCsrfToken().redirects(0)
    assert.lengthOf(links.sent(), 0)
  })

  test('the check-email page needs an email from the entry step', async ({ client }) => {
    const withoutEmail = await client.get('/auth/check-email').redirects(0)
    assertRedirect(withoutEmail, '/login')

    const withEmail = await client
      .get('/auth/check-email')
      .withSession({ 'auth.email': 'ada@example.com' })
      .withInertia()
    withEmail.assertInertiaComponent('auth/check_email')
    withEmail.assertInertiaPropsContains({ email: 'ada@example.com' })
  })

  test('signed-in users are sent away from the entry page', async ({ client }) => {
    const user = await User.create({ email: 'ada@example.com' })

    const response = await client.get('/login').loginAs(user).redirects(0)
    assertRedirect(response, '/chats')
  })
})
