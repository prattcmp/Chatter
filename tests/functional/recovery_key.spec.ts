import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { DateTime } from 'luxon'
import User from '#models/user'
import E2eeUnlockMethod from '#models/e2ee_unlock_method'
import { toB64, randomBytes } from '#shared/e2ee/bytes'
import { newAccountMasterKey, newRecoveryKey, wrapAmk } from '#shared/e2ee/backup'
import { overrideConfig } from '#tests/helpers'
import { TestDevice } from '#tests/e2ee_helpers'

/**
 * Settings → New recovery key: the browser re-wraps the master key with a
 * fresh recovery key, and the server swaps it in for the old one.
 */

const fresh = () => ({ 'auth.confirmed_at': Date.now() })
const stale = () => ({ 'auth.confirmed_at': Date.now() - 60 * 60_000 })

async function person(email: string) {
  return User.create({ email, fullName: 'Ada Lovelace', emailVerifiedAt: DateTime.now() })
}

async function recoveryMethod(user: User, kind: 'recovery' | 'password' = 'recovery') {
  const salt = randomBytes(16)
  return {
    kind,
    salt: toB64(salt),
    kdfParams: {},
    wrappedAmk: await wrapAmk(
      newAccountMasterKey(),
      String(user.id),
      'recovery',
      newRecoveryKey(),
      salt
    ),
    label: 'Recovery key',
  }
}

function replace(client: any, user: User, method: unknown, session: Record<string, unknown>) {
  return client
    .put('/e2ee/recovery-key')
    .loginAs(user)
    .withSession(session)
    .withCsrfToken()
    .header('accept', 'application/json')
    .json({ method })
}

const recoveries = (user: User) =>
  E2eeUnlockMethod.query().where('userId', user.id).where('kind', 'recovery')

test.group('Recovery key / replace', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('replaces the old recovery key with the new one', async ({ client, assert }) => {
    const ada = await person('ada@example.com')
    await TestDevice.create(client, ada)
    const [old] = await recoveries(ada)

    const method = await recoveryMethod(ada)
    const response = await replace(client, ada, method, fresh())
    response.assertStatus(200)

    const now = await recoveries(ada)
    assert.lengthOf(now, 1)
    assert.notEqual(now[0].id, old.id)
    assert.equal(now[0].salt, method.salt)
    // The response is the new identity state, ready for the browser.
    assert.equal(
      response.body().unlockMethods.filter((m: { kind: string }) => m.kind === 'recovery').length,
      1
    )
  })

  test('needs a recent confirmation, and changes nothing without one', async ({
    client,
    assert,
  }) => {
    const ada = await person('ada@example.com')
    await TestDevice.create(client, ada)
    const [old] = await recoveries(ada)

    const response = await replace(client, ada, await recoveryMethod(ada), stale())
    response.assertStatus(403)
    assert.equal(response.body().error, 'confirm')
    const now = await recoveries(ada)
    assert.deepEqual(
      now.map((m) => m.id),
      [old.id]
    )
  })

  test('only accepts a recovery key', async ({ client, assert }) => {
    const ada = await person('ada@example.com')
    await TestDevice.create(client, ada)
    const [old] = await recoveries(ada)

    const response = await replace(client, ada, await recoveryMethod(ada, 'password'), fresh())
    response.assertStatus(422)
    assert.lengthOf(await E2eeUnlockMethod.query().where('userId', ada.id), 1)
    const [kept] = await recoveries(ada)
    assert.equal(kept.id, old.id)
  })

  test('needs encryption to be set up first', async ({ client }) => {
    const ada = await person('ada@example.com')
    const response = await replace(client, ada, await recoveryMethod(ada), fresh())
    response.assertStatus(409)
  })

  test('the settings page asks to confirm it is you first', async ({ client }) => {
    const ada = await person('ada@example.com')
    const response = await client
      .get('/settings/security/recovery-key')
      .loginAs(ada)
      .withSession(stale())
      .redirects(0)
    response.assertStatus(302)
    response.assertHeader('location', '/settings/security/confirm')
  })
})
