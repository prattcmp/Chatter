import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import DefaultUserService from '#services/default_user_service'
import { overrideConfig } from '#tests/helpers'
import { fill, form, submit } from './helpers.js'

/**
 * AUTH_ENABLED=false, clicked through in a real browser. Assertions are
 * about URLs and data, not UI text, so the pages can change freely.
 */
test.group('Browser: auth disabled', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', false))

  test('first run asks for a name, then opens chat', async ({ visit, assert }) => {
    const page = await visit('/')
    await page.waitForURL('**/start')

    await fill(page, 'fullName', 'Ada Lovelace')
    await submit(page, '/start')

    await page.waitForURL('**/chats')
    const user = await DefaultUserService.find()
    assert.equal(user?.fullName, 'Ada Lovelace')

    // There is only the default user, so logging out isn't offered.
    assert.equal(await form(page, '/logout').count(), 0)
  })

  test('returning visitors skip the name page', async ({ visit }) => {
    await DefaultUserService.create('Ada')

    // A fresh browser context has no session, like a new device.
    const page = await visit('/')
    await page.assertPath('/chats')
  })
})
