import { test } from '@japa/runner'
import User from '#models/user'
import DefaultUserService from '#services/default_user_service'
import { overrideConfig, resetDatabase } from '#tests/helpers'

test.group('DefaultUserService', (group) => {
  group.each.setup(resetDatabase)

  test('creates a passwordless default user once, only when auth is disabled', async ({
    assert,
    cleanup,
  }) => {
    cleanup(overrideConfig('chatter.auth.enabled', false))
    assert.isTrue(DefaultUserService.isActive())

    cleanup(overrideConfig('chatter.auth.enabled', true))
    assert.isFalse(DefaultUserService.isActive())

    // Creates a passwordless default user once, findable only after that.
    assert.isNull(await DefaultUserService.find())
    const first = await DefaultUserService.create('Ada')
    // A double submit must not create a second user or rename the first.
    const second = await DefaultUserService.create('Someone else')

    assert.equal(first.id, second.id)
    assert.equal(first.email, 'default@chatter.local')
    assert.equal(second.fullName, 'Ada')
    assert.isFalse(first.hasPassword)
    assert.lengthOf(await User.all(), 1)
    const found = await DefaultUserService.find()
    assert.equal(found?.fullName, 'Ada')
  })
})
