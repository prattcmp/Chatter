import { test } from '@japa/runner'
import User from '#models/user'
import DefaultUserService from '#services/default_user_service'
import { overrideConfig, resetDatabase } from '#tests/helpers'

/**
 * Settings → Appearance (theme and text size). Both settings are kept on
 * the device, so the page has no data; it only sits behind sign-in, like
 * the rest of Settings.
 */
test.group('Settings / appearance', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('opens for a signed-in account', async ({ client }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const response = await client.get('/settings/appearance').loginAs(user).accept('json')
    response.assertStatus(200)
    response.assertBody({})
  })

  test('a signed-out fetch gets 401', async ({ client }) => {
    const response = await client.get('/settings/appearance').accept('json')
    response.assertStatus(401)
  })

  test('is not there with auth disabled', async ({ client }) => {
    overrideConfig('chatter.auth.enabled', false)
    const user = await DefaultUserService.create('Ada')
    const response = await client.get('/settings/appearance').loginAs(user).redirects(0)
    response.assertStatus(404)
  })
})
