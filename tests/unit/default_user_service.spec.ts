import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import DefaultUserService from '#services/default_user_service'
import { overrideConfig } from '#tests/helpers'

test.group('DefaultUserService', (group) => {
  group.each.setup(() => testUtils.db().truncate())

  test('is active only when auth is disabled', ({ assert, cleanup }) => {
    cleanup(overrideConfig('chatter.auth.enabled', false))
    assert.isTrue(DefaultUserService.isActive())

    cleanup(overrideConfig('chatter.auth.enabled', true))
    assert.isFalse(DefaultUserService.isActive())
  })

  test('creates a passwordless default user once', async ({ assert }) => {
    const first = await DefaultUserService.create('Ada')
    // A double submit must not create a second user or rename the first.
    const second = await DefaultUserService.create('Someone else')

    assert.equal(first.id, second.id)
    assert.equal(first.email, 'default@chatter.local')
    assert.equal(second.fullName, 'Ada')
    assert.isFalse(first.hasPassword)
    assert.lengthOf(await User.all(), 1)
  })

  test('finds the default user only after it exists', async ({ assert }) => {
    assert.isNull(await DefaultUserService.find())
    await DefaultUserService.create('Ada')
    const found = await DefaultUserService.find()
    assert.equal(found?.fullName, 'Ada')
  })
})
