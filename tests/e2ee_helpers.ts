/**
 * A minimal end-to-end encryption client for functional tests: the same
 * protocol code the browser uses (shared/e2ee), talking to the real HTTP
 * API, without IndexedDB or WebAuthn.
 */
import type { ApiClient, ApiRequest } from '@japa/api-client'
import { randomBytes, toB64, fromUtf8 } from '#shared/e2ee/bytes'
import { EPOCHS, type IdentityKeys, generateDevice, generateIdentity } from '#shared/e2ee/keys'
import {
  newAccountMasterKey,
  newHistoryKey,
  newRecoveryKey,
  wrapAmk,
  wrapSecrets,
} from '#shared/e2ee/backup'
import type { LocalDevice } from '#shared/e2ee/session'
import type User from '#models/user'

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete'

/**
 * Key generation takes ~75 ms per account, so test accounts take theirs
 * from a ring of ready ones. 40 is more than any test creates, so keys are
 * unique within a test; reusing them across tests is fine because the
 * database is emptied in between. Copies, because the client wipes used
 * one-time keys in place.
 */
const KEY_RING_SIZE = 40
const keyRing: { identity: IdentityKeys; device: ReturnType<typeof generateDevice> }[] = []
let nextKeys = 0

function accountKeys() {
  const slot = nextKeys++ % KEY_RING_SIZE
  if (!keyRing[slot]) {
    const identity = generateIdentity()
    keyRing[slot] = { identity, device: generateDevice(identity, EPOCHS) }
  }
  return structuredClone(keyRing[slot])
}

export class TestDevice {
  constructor(
    readonly user: User,
    readonly local: LocalDevice
  ) {}

  get deviceId() {
    return this.local.deviceId
  }

  /** Sets up an identity (with a recovery key) and registers one device. */
  static async create(client: ApiClient, user: User) {
    const { identity, device } = accountKeys()
    const amk = newAccountMasterKey()
    const salt = randomBytes(16)
    const identityResponse = await call(client, user, null, 'put', '/e2ee/identity', {
      identity: identity.public,
      wrappedSecrets: await wrapSecrets(amk, String(user.id), {
        ...identity.secrets,
        historyKey: newHistoryKey(),
      }),
      unlockMethods: [
        {
          kind: 'recovery',
          salt: toB64(salt),
          kdfParams: {},
          wrappedAmk: await wrapAmk(amk, String(user.id), 'recovery', newRecoveryKey(), salt),
        },
      ],
      expectedVersion: 0,
    })
    identityResponse.assertStatus(200)

    const { registration, secrets } = device
    const deviceResponse = await call(client, user, null, 'post', '/e2ee/devices', {
      name: 'Test browser',
      registration,
    })
    deviceResponse.assertStatus(201)
    return new TestDevice(user, {
      identity,
      deviceId: registration.deviceId,
      secrets,
    })
  }

  call(client: ApiClient, method: Method, url: string, body?: unknown) {
    return call(client, this.user, this.deviceId, method, url, body)
  }
}

/** A JSON request as `user`, optionally from `deviceId`. */
export function call(
  client: ApiClient,
  user: User,
  deviceId: string | null,
  method: Method,
  url: string,
  body?: unknown
) {
  let request: ApiRequest = client[method](url).loginAs(user).header('accept', 'application/json')
  if (method !== 'get') request = request.withCsrfToken()
  if (deviceId) request = request.header('x-chatter-device', deviceId)
  if (body !== undefined) request = request.json(body as object)
  return request
}

/** Waits for fire-and-forget work (queued invite mail) to settle. */
export async function settle(check: () => boolean, timeoutMs = 2000) {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) return false
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return true
}

export { fromUtf8 }
