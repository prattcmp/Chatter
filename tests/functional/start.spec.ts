import { test } from '@japa/runner'
import User from '#models/user'
import { assertRedirect, overrideConfig, resetDatabase } from '#tests/helpers'

/**
 * /start with auth enabled: shown while the account has no name, so the name
 * is confirmed once, on the first sign-in.
 * (The auth-disabled /start flow is covered in auth_disabled.spec.ts.)
 */
test.group('Name step (auth enabled)', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('signed-out visitors sign in first; named accounts skip the step and keep the name', async ({
    client,
    assert,
  }) => {
    assertRedirect(await client.get('/start').redirects(0), '/login')

    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    assertRedirect(await client.get('/start').loginAs(user).redirects(0), '/chats')
    const allowed = await client.get('/chats').loginAs(user).redirects(0)
    allowed.assertStatus(200)

    // The name cannot be changed here once it is set.
    const rename = await client
      .post('/start')
      .loginAs(user)
      .form({ fullName: 'Someone else' })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(rename, '/chats')
    await user.refresh()
    assert.equal(user.fullName, 'Ada')
  })

  test('an unnamed account confirms its name, prefilled from a provider, before the app', async ({
    client,
    assert,
  }) => {
    const user = await User.create({ email: 'ada@example.com' })

    // The app is off-limits until the name is confirmed.
    assertRedirect(await client.get('/chats').loginAs(user).redirects(0), '/start')

    const blank = await client.get('/start').loginAs(user).accept('json')
    blank.assertBodyContains({ fullName: '' })

    // A social provider's name prefills the field.
    const prefilled = await client
      .get('/start')
      .loginAs(user)
      .withSession({ 'auth.suggested_name': 'Ada Lovelace' })
      .accept('json')
    prefilled.assertBodyContains({ fullName: 'Ada Lovelace' })

    // Saving the name continues to the optional setup step.
    const saved = await client
      .post('/start')
      .loginAs(user)
      .withSession({ 'auth.suggested_name': 'Ada' })
      .form({ fullName: 'Ada Lovelace' })
      .withCsrfToken()
      .redirects(0)
    assertRedirect(saved, '/account/setup')
    saved.assertSessionMissing('auth.suggested_name')
    await user.refresh()
    assert.equal(user.fullName, 'Ada Lovelace')
  })
})
