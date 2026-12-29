import { test } from '@japa/runner'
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
  assertRedirect,
  changePasswordRequest,
  explicitlyConfirmed,
  givePassword,
  justSignedIn,
  newPasswordProof,
  passwordProof,
  passwordIs,
  passwordKeys,
  recentlyConfirmed,
  withSignIn,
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

function postChange(
  client: any,
  user: User,
  session: object,
  body: object,
  confirmed = recentlyConfirmed
) {
  return client
    .post('/settings/security/password')
    .loginAs(user)
    .withSession(confirmed(session as Record<string, unknown>))
    .header('referrer', '/settings/security')
    .json(body)
    .withCsrfToken()
    .redirects(0)
}

test.group('Password-wrapped encryption keys', (group) => {
  withSignIn(group)
  // Each new password is an Argon2id derivation at the real parameters.
  group.each.timeout(20_000)

  test('the key state shows only the login public key; a change carries the master key', async ({
    client,
    assert,
  }) => {
    const { user, amk } = await setUp(client)
    const old = await passwordKeys(user.email!, OLD)
    const state = await call(client, user, null, 'get', '/e2ee/identity')
    assert.deepEqual(state.body().loginKey, old.publicKey)
    assert.includeMembers(
      state.body().unlockMethods.map((m: any) => m.kind),
      ['recovery', 'password']
    )
    // Only the public key: the password-derived unlock value never left the "browser".
    assert.notInclude(JSON.stringify(state.body()), toB64(old.unlock))

    const [method] = await passwordMethods(user)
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

  test('a refused change keeps the password method; one without a re-wrapped key drops it', async ({
    client,
    assert,
  }) => {
    const { user } = await setUp(client)

    // Only a password-kind method can ride along with a change.
    const unlockMethod = {
      kind: 'passkey',
      credentialId: 'abc',
      salt: toB64(randomBytes(16)),
      kdfParams: {},
      wrappedAmk: { iv: toB64(randomBytes(12)), ct: toB64(randomBytes(48)) },
    }
    const passkey = await changePasswordRequest(user.email!, OLD, NEW, { unlockMethod })
    await postChange(client, user, passkey.session, passkey.body)
    assert.isTrue(await passwordIs(user, OLD))
    assert.lengthOf(
      await E2eeUnlockMethod.query().where('userId', user.id).where('kind', 'passkey'),
      0
    )

    const wrong = await changePasswordRequest(user.email!, 'wrong-password', NEW)
    await postChange(client, user, wrong.session, wrong.body)
    assert.isTrue(await passwordIs(user, OLD))
    assert.lengthOf(await passwordMethods(user), 1)

    const plain = await changePasswordRequest(user.email!, OLD, NEW)
    await postChange(client, user, plain.session, plain.body)
    assert.isTrue(await passwordIs(user, NEW))
    assert.lengthOf(await passwordMethods(user), 0)
    // The recovery key still works.
    const recovery = await E2eeUnlockMethod.query()
      .where('userId', user.id)
      .where('kind', 'recovery')
    assert.lengthOf(recovery, 1)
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
  withSignIn(group)
  group.each.timeout(20_000)

  const passwordless = () => User.create({ email: 'grace@example.com', fullName: 'Grace' })

  test('the challenge needs a recent confirmation; the password signs in and unlocks', async ({
    client,
    assert,
  }) => {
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

  test('a new password needs a confirmation, a password wrap, fresh proof, no password', async ({
    client,
    assert,
  }) => {
    const user = await passwordless()
    const refused = async (status: number, session: object, body: object) => {
      const response = await putIdentity(client, user, session, body)
      response.assertStatus(status)
      await user.refresh()
      assert.isFalse(user.hasPassword)
    }

    // Without a recent confirmation.
    const unconfirmed = await newPasswordProof(user.email!, TEST_PASSWORD)
    await refused(403, unconfirmed.session, {
      ...(await identityBody(user, unconfirmed.keys.unlock)),
      login: { newKey: unconfirmed.newKey, proof: unconfirmed.proof },
    })

    // The new password must also unlock the keys.
    const unwrapped = await newPasswordProof(user.email!, TEST_PASSWORD)
    await refused(422, recentlyConfirmed(unwrapped.session), {
      ...(await identityBody(user, null)),
      login: { newKey: unwrapped.newKey, proof: unwrapped.proof },
    })

    // Same password and key, but the proof signs another nonce than this session's.
    const mine = await newPasswordProof(user.email!, TEST_PASSWORD)
    const stale = await newPasswordProof(user.email!, TEST_PASSWORD)
    await refused(422, recentlyConfirmed(mine.session), {
      ...(await identityBody(user, mine.keys.unlock)),
      login: { newKey: mine.newKey, proof: stale.proof },
    })

    // New passphrase-kind methods are no longer accepted.
    const body = await identityBody(user, null)
    body.unlockMethods.push({
      kind: 'passphrase',
      salt: toB64(randomBytes(16)),
      kdfParams: { iterations: 600_000 },
      wrappedAmk: { iv: toB64(randomBytes(12)), ct: toB64(randomBytes(48)) },
    })
    await refused(422, recentlyConfirmed(), body)

    // An account that has a password can't replace it this way.
    const ada = await givePassword(
      await User.create({ email: 'ada@example.com', fullName: 'Ada' }),
      OLD
    )
    const replacing = await newPasswordProof(ada.email!, NEW)
    const response = await putIdentity(client, ada, recentlyConfirmed(replacing.session), {
      ...(await identityBody(ada, replacing.keys.unlock)),
      login: { newKey: replacing.newKey, proof: replacing.proof },
    })
    response.assertStatus(409)
    assert.isTrue(await passwordIs(ada, OLD))
  })
})

/**
 * A phone (or email) account gets its password the first time it turns on
 * encryption. If that password is forgotten, resetting encryption (or the
 * Security page) can replace it after a "confirm it's you", since nothing
 * the old password unlocked is kept. That has to be the confirm step itself:
 * a recent sign-in, enough for other security changes, isn't, or someone at
 * a computer the owner just signed in on could take the account.
 */
test.group('Replacing a forgotten password', (group) => {
  withSignIn(group)
  group.each.timeout(20_000)

  /** A phone-only account whose first encryption setup created its password. */
  async function phoneUserWithKeys(client: any) {
    const user = await givePassword(
      await User.create({ phone: '+14155550142', fullName: 'Chris' }),
      OLD
    )
    const old = await passwordKeys(user.passwordId, OLD)
    const first = await putIdentity(client, user, {}, await identityBody(user, old.unlock))
    first.assertStatus(200)
    return user
  }

  function resetBody(body: Awaited<ReturnType<typeof identityBody>>) {
    return { ...body, expectedVersion: 1 }
  }

  test('a reset can replace the forgotten password, after a confirmation', async ({
    client,
    assert,
  }) => {
    const user = await phoneUserWithKeys(client)

    // The challenge refuses an account with a password unless it's replacing it.
    const plain = await client
      .post('/e2ee/password-challenge')
      .loginAs(user)
      .withSession(recentlyConfirmed())
      .header('accept', 'application/json')
      .withCsrfToken()
    plain.assertStatus(409)
    const unconfirmed = await client
      .post('/e2ee/password-challenge')
      .loginAs(user)
      .header('accept', 'application/json')
      .json({ replace: true })
      .withCsrfToken()
    unconfirmed.assertStatus(403)
    assert.equal(unconfirmed.body().error, 'confirm')
    // A recent sign-in isn't enough to replace a password, only the confirm step.
    const signedIn = await client
      .post('/e2ee/password-challenge')
      .loginAs(user)
      .withSession(justSignedIn())
      .header('accept', 'application/json')
      .json({ replace: true })
      .withCsrfToken()
    signedIn.assertStatus(403)
    assert.equal(signedIn.body().error, 'confirm')
    const replacing = await client
      .post('/e2ee/password-challenge')
      .loginAs(user)
      .withSession(explicitlyConfirmed())
      .header('accept', 'application/json')
      .json({ replace: true })
      .withCsrfToken()
    replacing.assertStatus(200)

    // Without a recent confirmation, nothing changes; nor after only signing in.
    const stale = await newPasswordProof(user.passwordId, NEW)
    const refused = await putIdentity(client, user, stale.session, {
      ...resetBody(await identityBody(user, stale.keys.unlock)),
      login: { newKey: stale.newKey, proof: stale.proof, replace: true },
    })
    refused.assertStatus(403)
    const justIn = await newPasswordProof(user.passwordId, NEW)
    const refusedToo = await putIdentity(client, user, justSignedIn(justIn.session), {
      ...resetBody(await identityBody(user, justIn.keys.unlock)),
      login: { newKey: justIn.newKey, proof: justIn.proof, replace: true },
    })
    refusedToo.assertStatus(403)
    assert.equal(refusedToo.body().error, 'confirm')
    assert.isTrue(await passwordIs(user, OLD))

    const fresh = await newPasswordProof(user.passwordId, NEW)
    const response = await putIdentity(client, user, explicitlyConfirmed(fresh.session), {
      ...resetBody(await identityBody(user, fresh.keys.unlock)),
      login: { newKey: fresh.newKey, proof: fresh.proof, replace: true },
    })
    response.assertStatus(200)
    assert.deepEqual(response.body().loginKey, fresh.keys.publicKey)
    assert.isTrue(await passwordIs(user, NEW))
    // Other sessions are signed out, as with any password change.
    assert.equal(user.sessionVersion, 1)

    // The new password unlocks the new keys; nothing the old one wrapped is left.
    const methods = await passwordMethods(user)
    assert.lengthOf(methods, 1)
    const id = String(user.id)
    await unwrapAmk(
      id,
      'password',
      fresh.keys.unlock,
      fromB64(methods[0].salt),
      JSON.parse(methods[0].wrappedAmk)
    )
    const old = await passwordKeys(user.passwordId, OLD)
    let oldOpens = true
    try {
      await unwrapAmk(
        id,
        'password',
        old.unlock,
        fromB64(methods[0].salt),
        JSON.parse(methods[0].wrappedAmk)
      )
    } catch {
      oldOpens = false
    }
    assert.isFalse(oldOpens)
  })

  test('a replacing password must still unlock the keys it comes with', async ({
    client,
    assert,
  }) => {
    const user = await phoneUserWithKeys(client)
    const fresh = await newPasswordProof(user.passwordId, NEW)
    const response = await putIdentity(client, user, explicitlyConfirmed(fresh.session), {
      ...resetBody(await identityBody(user, null)),
      login: { newKey: fresh.newKey, proof: fresh.proof, replace: true },
    })
    response.assertStatus(422)
    assert.isTrue(await passwordIs(user, OLD))
  })

  test('a reset confirms first, and comes back to the page that asked', async ({
    client,
    assert,
  }) => {
    const user = await phoneUserWithKeys(client)
    const check = (session: ReturnType<typeof justSignedIn> | null, body: object) =>
      client
        .post('/e2ee/confirm-check')
        .loginAs(user)
        .withSession(session ?? {})
        .header('accept', 'application/json')
        .json(body)
        .withCsrfToken()

    // Not confirmed: back to the page that asked, marked to reopen the reset.
    const stale = await check(null, { returnTo: '/mail?e2ee=reset' })
    stale.assertStatus(403)
    assert.equal(stale.body().error, 'confirm')
    assert.equal(stale.body().confirmUrl, '/settings/security/confirm')
    stale.assertSession('auth.intended', '/mail?e2ee=reset')

    // Somewhere that isn't a page on this site: the usual /chats.
    for (const returnTo of ['//evil.example', '/\\evil.example', 'https://evil.example', '/\t/x']) {
      const refused = await check(null, { returnTo })
      refused.assertStatus(403)
      refused.assertSession('auth.intended', '/chats')
    }

    // A recent sign-in starts a reset, but not replacing a forgotten password,
    // whose confirm page then leads with the other ways to confirm.
    const reset = await check(justSignedIn(), {})
    reset.assertStatus(200)
    const forgot = await check(justSignedIn(), { explicit: true, returnTo: '/chats?e2ee=forgot' })
    forgot.assertStatus(403)
    assert.equal(forgot.body().confirmUrl, '/settings/security/confirm?forgot=1')
    forgot.assertSession('auth.intended', '/chats?e2ee=forgot')
    const confirmed = await check(explicitlyConfirmed(), { explicit: true })
    confirmed.assertStatus(200)

    // The password challenge comes back to the page that asked too.
    const challenge = await client
      .post('/e2ee/password-challenge')
      .loginAs(user)
      .header('accept', 'application/json')
      .json({ replace: true, returnTo: '/chats?e2ee=forgot' })
      .withCsrfToken()
    challenge.assertStatus(403)
    challenge.assertSession('auth.intended', '/chats?e2ee=forgot')

    // The confirm page knows when the password was forgotten.
    const page = await client
      .get('/settings/security/confirm?forgot=1')
      .loginAs(user)
      .header('accept', 'application/json')
    page.assertStatus(200)
    assert.isTrue(JSON.stringify(page.body()).includes('"forgot":true'))
  })

  test('the Security page sets a new password without the forgotten one', async ({
    client,
    assert,
  }) => {
    const user = await phoneUserWithKeys(client)

    // The route itself asks to confirm it's you first.
    const unconfirmed = await newPasswordProof(user.passwordId, NEW)
    const redirected = await client
      .post('/settings/security/password')
      .loginAs(user)
      .withSession(unconfirmed.session)
      .header('referrer', '/settings/security')
      .json({ newKey: unconfirmed.newKey, proof: unconfirmed.proof, forgot: true })
      .withCsrfToken()
      .redirects(0)
    redirected.assertStatus(302)
    assert.include(redirected.header('location'), '/settings/security/confirm')
    assert.isTrue(await passwordIs(user, OLD))

    // A recent sign-in, enough for this route otherwise, isn't enough to skip the
    // current password: back to confirm it's you, with no nonce spent.
    const signedIn = await changePasswordRequest(user.passwordId, null, NEW, { forgot: true })
    const bounced = await postChange(client, user, signedIn.session, signedIn.body, justSignedIn)
    assertRedirect(bounced, '/settings/security/confirm')
    assert.include(bounced.header('location'), 'forgot=1')
    bounced.assertSession('auth.intended', '/settings/security')
    assert.isTrue(await passwordIs(user, OLD))

    // Without `forgot`, the current password is still required.
    const missing = await changePasswordRequest(user.passwordId, null, NEW)
    await postChange(client, user, missing.session, missing.body)
    assert.isTrue(await passwordIs(user, OLD))

    // A forgotten password can't re-wrap the keys: a method sent along is ignored.
    const unlockMethod = {
      kind: 'password',
      salt: toB64(randomBytes(16)),
      kdfParams: {},
      wrappedAmk: { iv: toB64(randomBytes(12)), ct: toB64(randomBytes(48)) },
    }
    const forgot = await changePasswordRequest(user.passwordId, null, NEW, {
      forgot: true,
      unlockMethod,
    })
    const response = await postChange(
      client,
      user,
      forgot.session,
      forgot.body,
      explicitlyConfirmed
    )
    assertRedirect(response, '/settings/security')
    assert.isTrue(await passwordIs(user, NEW))
    assert.equal(user.sessionVersion, 1)
    assert.lengthOf(await passwordMethods(user), 0)
    // The keys still open with the recovery key.
    const recovery = await E2eeUnlockMethod.query()
      .where('userId', user.id)
      .where('kind', 'recovery')
    assert.lengthOf(recovery, 1)
  })
})
