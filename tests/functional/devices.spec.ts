import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { sqlTime } from '#services/database'
import E2eeDevice from '#models/e2ee_device'
import User from '#models/user'
import { MAX_DEVICES_PER_USER, MAX_PASSKEYS_PER_USER } from '#services/e2ee_service'
import { EPOCHS, generateDevice } from '#shared/e2ee/keys'
import { TestDevice, call } from '#tests/e2ee_helpers'
import { overrideConfig, recentlyConfirmed, resetDatabase } from '#tests/helpers'
import E2eeUnlockMethod from '#models/e2ee_unlock_method'
import { randomBytes, toB64 } from '#shared/e2ee/bytes'

test.group('Encryption devices', (group) => {
  group.each.setup(resetDatabase)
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

  test('a browser revokes its own device with the secret it got when it registered', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const first = await TestDevice.create(client, ada)
    const { registration } = generateDevice(first.local.identity, EPOCHS)
    const registered = await call(client, ada, null, 'post', '/e2ee/devices', {
      name: 'Test browser',
      registration,
    })
    registered.assertStatus(201)
    const token: string = registered.body().revokeToken
    assert.isString(token)

    const revoked = await call(
      client,
      ada,
      registration.deviceId,
      'delete',
      `/e2ee/devices/${registration.deviceId}`
    ).header('x-chatter-device-token', token)
    revoked.assertStatus(200)
    const device = await E2eeDevice.findByOrFail('publicId', registration.deviceId)
    assert.isNotNull(device.revokedAt)
  }).timeout(30_000)

  test('claiming to be another device by its id needs a confirmation', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const phone = await TestDevice.create(client, ada)

    // Any session can list the ids, so the header alone proves nothing.
    for (const token of [undefined, 'not-the-token']) {
      let request = call(client, ada, phone.deviceId, 'delete', `/e2ee/devices/${phone.deviceId}`)
      if (token) request = request.header('x-chatter-device-token', token)
      const response = await request
      response.assertStatus(403)
      response.assertBodyContains({ error: 'confirm' })
    }
    const device = await E2eeDevice.findByOrFail('publicId', phone.deviceId)
    assert.isNull(device.revokedAt)

    // After confirming it's them, they can.
    const confirmed = await call(
      client,
      ada,
      null,
      'delete',
      `/e2ee/devices/${phone.deviceId}`
    ).withSession(recentlyConfirmed())
    confirmed.assertStatus(200)
  }).timeout(30_000)

  test('only passkeys can be added as unlock methods, up to a limit', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await TestDevice.create(client, ada)
    const method = (kind: string) => ({
      kind,
      credentialId: kind === 'passkey' ? toB64(randomBytes(16)) : null,
      salt: toB64(randomBytes(16)),
      kdfParams: {},
      wrappedAmk: { iv: toB64(randomBytes(12)), ct: toB64(randomBytes(48)) },
    })

    // A borrowed session can't add a recovery key or password of its own.
    for (const kind of ['recovery', 'password']) {
      const refused = await call(client, ada, null, 'post', '/e2ee/unlock-methods', {
        method: method(kind),
      })
      refused.assertStatus(422)
    }

    for (let i = 0; i < MAX_PASSKEYS_PER_USER; i++) {
      const added = await call(client, ada, null, 'post', '/e2ee/unlock-methods', {
        method: method('passkey'),
      })
      added.assertStatus(201)
    }
    const full = await call(client, ada, null, 'post', '/e2ee/unlock-methods', {
      method: method('passkey'),
    })
    full.assertStatus(422)
    const passkeys = await E2eeUnlockMethod.query().where('userId', ada.id).where('kind', 'passkey')
    assert.lengthOf(passkeys, MAX_PASSKEYS_PER_USER)
  }).timeout(30_000)
})
