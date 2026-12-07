import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import E2eeUnlockMethod from '#models/e2ee_unlock_method'
import { fromB64, randomBytes, toB64 } from '#shared/e2ee/bytes'
import { generateIdentity } from '#shared/e2ee/keys'
import {
  type UnlockKind,
  newAccountMasterKey,
  newHistoryKey,
  newRecoveryKey,
  unwrapAmk,
  wrapAmk,
  wrapSecrets,
} from '#shared/e2ee/backup'
import { call } from '#tests/e2ee_helpers'
import {
  TEST_PASSWORD,
  changePasswordRequest,
  givePassword,
  newPasswordProof,
  passwordProof,
  overrideConfig,
  passwordIs,
  passwordKeys,
  recentlyConfirmed,
} from '#tests/helpers'

const OLD = 'old-password'
const NEW = 'new-password'

/** A password user whose encryption keys can be unlocked with that password. */
async function setUp(client: any) {
  const user = await givePassword(
    await User.create({ email: 'ada@example.com', fullName: 'Ada' }),
    OLD
  )
  const amk = newAccountMasterKey()
  const identity = generateIdentity()
  const id = String(user.id)
  const old = await passwordKeys(user.email!, OLD)
  const recoverySalt = randomBytes(16)
  const passwordSalt = randomBytes(16)

  const response = await call(client, user, null, 'put', '/e2ee/identity', {
    identity: identity.public,
    wrappedSecrets: await wrapSecrets(amk, id, {
      ...identity.secrets,
      historyKey: newHistoryKey(),
    }),
    unlockMethods: [
      {
        kind: 'recovery',
        salt: toB64(recoverySalt),
        kdfParams: {},
        wrappedAmk: await wrapAmk(amk, id, 'recovery', newRecoveryKey(), recoverySalt),
      },
      {
        kind: 'password',
        salt: toB64(passwordSalt),
        kdfParams: {},
        wrappedAmk: await wrapAmk(amk, id, 'password', old.unlock, passwordSalt),
      },
    ],
    expectedVersion: 0,
  })
  response.assertStatus(200)
  return { user, amk }
}

async function passwordMethods(user: User) {
  return E2eeUnlockMethod.query().where('userId', user.id).where('kind', 'password')
}

function postChange(client: any, user: User, session: object, body: object) {
  return client
    .post('/settings/security/password')
    .loginAs(user)
    .withSession(recentlyConfirmed(session as Record<string, unknown>))
    .header('referrer', '/settings/security')
    .json(body)
    .withCsrfToken()
    .redirects(0)
}

test.group('Password-wrapped encryption keys', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  // Each new password is an Argon2id derivation at the real parameters.
  group.each.timeout(20_000)

  test('the key state includes the login public key, never anything secret', async ({
    client,
    assert,
  }) => {
    const { user } = await setUp(client)
    const response = await call(client, user, null, 'get', '/e2ee/identity')
    const { publicKey } = await passwordKeys(user.email!, OLD)
    assert.deepEqual(response.body().loginKey, publicKey)
    assert.includeMembers(
      response.body().unlockMethods.map((m: any) => m.kind),
      ['recovery', 'password']
    )
    // Only the public key: the password-derived unlock value never left the "browser".
    const { unlock } = await passwordKeys(user.email!, OLD)
    assert.notInclude(JSON.stringify(response.body()), toB64(unlock))
  })

  test('a password change carries the re-wrapped master key over', async ({ client, assert }) => {
    const { user, amk } = await setUp(client)
    const [method] = await passwordMethods(user)
    const old = await passwordKeys(user.email!, OLD)
    const fresh = await passwordKeys(user.email!, NEW)
    const id = String(user.id)

    // What the Security page does: unwrap with the old password, wrap with the new.
    const unwrapped = await unwrapAmk(
      id,
      'password',
      old.unlock,
      fromB64(method.salt),
      JSON.parse(method.wrappedAmk)
    )
    const salt = randomBytes(16)
    const unlockMethod = {
      kind: 'password',
      salt: toB64(salt),
      kdfParams: {},
      wrappedAmk: await wrapAmk(unwrapped, id, 'password', fresh.unlock, salt),
    }
    const { session, body } = await changePasswordRequest(user.email!, OLD, NEW, { unlockMethod })

    const response = await postChange(client, user, session, body)
    response.assertStatus(302)
    assert.isTrue(await passwordIs(user, NEW))

    const methods = await passwordMethods(user)
    assert.lengthOf(methods, 1)
    const reopened = await unwrapAmk(
      id,
      'password',
      fresh.unlock,
      fromB64(methods[0].salt),
      JSON.parse(methods[0].wrappedAmk)
    )
    assert.deepEqual(reopened, amk)
  })

  test('without a re-wrapped key, the stale password method is deleted', async ({
    client,
    assert,
  }) => {
    const { user } = await setUp(client)
    const { session, body } = await changePasswordRequest(user.email!, OLD, NEW)

    await postChange(client, user, session, body)

    assert.isTrue(await passwordIs(user, NEW))
    assert.lengthOf(await passwordMethods(user), 0)
    // The recovery key still works.
    const recovery = await E2eeUnlockMethod.query()
      .where('userId', user.id)
      .where('kind', 'recovery')
    assert.lengthOf(recovery, 1)
  })

  test('only a password-kind method can ride along with a change', async ({ client, assert }) => {
    const { user } = await setUp(client)
    const salt = randomBytes(16)
    const unlockMethod = {
      kind: 'passkey',
      credentialId: 'abc',
      salt: toB64(salt),
      kdfParams: {},
      wrappedAmk: { iv: toB64(randomBytes(12)), ct: toB64(randomBytes(48)) },
    }
    const { session, body } = await changePasswordRequest(user.email!, OLD, NEW, { unlockMethod })

    await postChange(client, user, session, body)

    assert.isTrue(await passwordIs(user, OLD))
    assert.lengthOf(
      await E2eeUnlockMethod.query().where('userId', user.id).where('kind', 'passkey'),
      0
    )
  })

  test('a failed change leaves the password method alone', async ({ client, assert }) => {
    const { user } = await setUp(client)
    const { session, body } = await changePasswordRequest(user.email!, 'wrong-password', NEW)

    await postChange(client, user, session, body)

    assert.isTrue(await passwordIs(user, OLD))
    assert.lengthOf(await passwordMethods(user), 1)
  })
})

/** A first identity, with a recovery key and optionally a password wrap. */
async function identityBody(user: User, passwordUnlock: Uint8Array | null) {
  const amk = newAccountMasterKey()
  const identity = generateIdentity()
  const id = String(user.id)
  const methods: object[] = []
  const wraps: [UnlockKind, Uint8Array][] = [['recovery', newRecoveryKey()]]
  if (passwordUnlock) wraps.push(['password', passwordUnlock])
  for (const [kind, material] of wraps) {
    const salt = randomBytes(16)
    methods.push({
      kind,
      salt: toB64(salt),
      kdfParams: {},
      wrappedAmk: await wrapAmk(amk, id, kind, material, salt),
    })
  }
  return {
    identity: identity.public,
    wrappedSecrets: await wrapSecrets(amk, id, {
      ...identity.secrets,
      historyKey: newHistoryKey(),
    }),
    unlockMethods: methods,
    expectedVersion: 0,
  }
}

function putIdentity(client: any, user: User, session: object, body: object) {
  return client
    .put('/e2ee/identity')
    .loginAs(user)
    .withSession(session as Record<string, unknown>)
    .header('accept', 'application/json')
    .json(body)
    .withCsrfToken()
}

/**
 * Passwordless accounts create their password when turning on encryption:
 * one password that both signs in and unlocks the keys.
 */
test.group('Creating the password with encryption', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.timeout(20_000)

  const passwordless = () => User.create({ email: 'grace@example.com', fullName: 'Grace' })

  test('creates a password that signs in and unlocks', async ({ client, assert }) => {
    const user = await passwordless()
    const { session, newKey, proof, keys } = await newPasswordProof(user.email!, TEST_PASSWORD)

    const response = await putIdentity(client, user, recentlyConfirmed(session), {
      ...(await identityBody(user, keys.unlock)),
      login: { newKey, proof },
    })
    response.assertStatus(200)
    assert.deepEqual(response.body().loginKey, keys.publicKey)
    assert.isTrue(await passwordIs(user, TEST_PASSWORD))
    assert.lengthOf(await passwordMethods(user), 1)
    // Like any password change, other sessions are signed out.
    assert.equal(user.sessionVersion, 1)

    // And it signs in.
    const login = await passwordProof(user.email!, TEST_PASSWORD, 'login')
    const signIn = await client
      .post('/login/password')
      .withSession({ 'auth.email': user.email!, ...login.session })
      .json({ signature: login.signature })
      .withCsrfToken()
      .redirects(0)
    assert.exists(signIn.session('auth_web'))
  })

  test('the challenge endpoint needs a recent confirmation', async ({ client, assert }) => {
    const user = await passwordless()

    const stale = await client
      .post('/e2ee/password-challenge')
      .loginAs(user)
      .header('accept', 'application/json')
      .withCsrfToken()
    stale.assertStatus(403)
    assert.equal(stale.body().error, 'confirm')

    const fresh = await client
      .post('/e2ee/password-challenge')
      .loginAs(user)
      .withSession(recentlyConfirmed())
      .header('accept', 'application/json')
      .withCsrfToken()
    fresh.assertStatus(200)
    assert.match(fresh.body().nonce, /^[A-Za-z0-9_-]{43}$/)
  })

  test('creating a password needs a recent confirmation', async ({ client, assert }) => {
    const user = await passwordless()
    const { session, newKey, proof, keys } = await newPasswordProof(user.email!, TEST_PASSWORD)

    const response = await putIdentity(client, user, session, {
      ...(await identityBody(user, keys.unlock)),
      login: { newKey, proof },
    })
    response.assertStatus(403)
    await user.refresh()
    assert.isFalse(user.hasPassword)
  })

  test('the new password must also unlock the keys', async ({ client, assert }) => {
    const user = await passwordless()
    const { session, newKey, proof } = await newPasswordProof(user.email!, TEST_PASSWORD)

    const response = await putIdentity(client, user, recentlyConfirmed(session), {
      ...(await identityBody(user, null)),
      login: { newKey, proof },
    })
    response.assertStatus(422)
    await user.refresh()
    assert.isFalse(user.hasPassword)
  })

  test('a key without proof for this nonce is refused', async ({ client, assert }) => {
    const user = await passwordless()
    const mine = await newPasswordProof(user.email!, TEST_PASSWORD)
    const stale = await newPasswordProof(user.email!, TEST_PASSWORD)

    // Same password and key, but the proof signs another nonce than this session's.
    const response = await putIdentity(client, user, recentlyConfirmed(mine.session), {
      ...(await identityBody(user, mine.keys.unlock)),
      login: { newKey: mine.newKey, proof: stale.proof },
    })
    response.assertStatus(422)
    await user.refresh()
    assert.isFalse(user.hasPassword)
  })

  test("an account that has a password can't replace it this way", async ({ client, assert }) => {
    const user = await givePassword(await passwordless(), OLD)
    const { session, newKey, proof, keys } = await newPasswordProof(user.email!, NEW)

    const response = await putIdentity(client, user, recentlyConfirmed(session), {
      ...(await identityBody(user, keys.unlock)),
      login: { newKey, proof },
    })
    response.assertStatus(409)
    assert.isTrue(await passwordIs(user, OLD))
  })

  test('new passphrase-kind methods are no longer accepted', async ({ client }) => {
    const user = await passwordless()
    const body = await identityBody(user, null)
    const salt = randomBytes(16)
    body.unlockMethods.push({
      kind: 'passphrase',
      salt: toB64(salt),
      kdfParams: { iterations: 600_000 },
      wrappedAmk: { iv: toB64(randomBytes(12)), ct: toB64(randomBytes(48)) },
    })

    const response = await putIdentity(client, user, recentlyConfirmed(), body)
    response.assertStatus(422)
  })
})
