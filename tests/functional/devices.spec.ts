import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { DateTime } from 'luxon'
import { sqlTime } from '#services/database'
import E2eeDevice from '#models/e2ee_device'
import User from '#models/user'
import { MAX_DEVICES_PER_USER } from '#services/e2ee_service'
import { EPOCHS, generateDevice } from '#shared/e2ee/keys'
import { TestDevice, call } from '#tests/e2ee_helpers'
import { overrideConfig } from '#tests/helpers'

test.group('Encryption devices', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('at the limit, the device used least recently makes room', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const first = await TestDevice.create(client, ada)
    const register = async () => {
      const { registration } = generateDevice(first.local.identity, EPOCHS)
      const response = await call(client, ada, null, 'post', '/e2ee/devices', {
        name: 'Test browser',
        registration,
      })
      response.assertStatus(201)
      return registration.deviceId
    }
    const second = await register()
    for (let i = 2; i < MAX_DEVICES_PER_USER; i++) await register()
    await E2eeDevice.query()
      .where('publicId', second)
      .update({ lastSeenAt: sqlTime(DateTime.now().minus({ days: 1 })) })

    const latest = await register()

    const active = await E2eeDevice.query().whereNull('revokedAt')
    const ids = active.map((device) => device.publicId)
    assert.lengthOf(ids, MAX_DEVICES_PER_USER)
    assert.notInclude(ids, second)
    assert.includeMembers(ids, [first.deviceId, latest])
  }).timeout(30_000)
})
