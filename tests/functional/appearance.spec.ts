import { test } from '@japa/runner'
import User from '#models/user'
import { api } from '#tests/api'
import { withSignIn } from '#tests/helpers'

/**
 * Settings → Appearance (theme and text size). Both settings are kept on
 * the device, so the page has no data; it only sits behind sign-in, like
 * the rest of Settings. (With auth disabled it's a 404: auth_disabled.spec.ts.)
 */
test.group('Settings / appearance', (group) => {
  withSignIn(group)

  test('opens for a signed-in account; a signed-out fetch gets 401', async ({ client }) => {
    const user = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const response = await api(client, user).get('/settings/appearance')
    response.assertStatus(200)
    response.assertBody({})

    const signedOut = await client.get('/settings/appearance').accept('json')
    signedOut.assertStatus(401)
  })
})
