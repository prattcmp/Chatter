import { registerHooks } from 'node:module'
import { test } from '@japa/runner'
import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'
import { epochAt } from '#shared/e2ee/keys'
import { LOGIN_KDF, derivePasswordKeys } from '#shared/e2ee/password'

/**
 * This browser's account keys (frontend/lib/e2ee), against an in-memory
 * IndexedDB and a pretend server: what's deleted and when, and what a failed
 * unlock says. Loaded at run time: it's browser code, outside the server's
 * type checking, with the frontend's own names for its folders.
 */
const ROOT = new URL('../../../', import.meta.url)
const FOLDERS: [string, string][] = [
  ['~/', 'frontend/'],
  ['@shared/', 'shared/'],
]

const PASSWORD = 'correct horse battery'
const OTHER = 'another long password'
const USER = { id: 7, email: 'ada@example.com', passwordId: 'ada@example.com', fullName: 'Ada' }
const REVOKED = { error: 'This browser needs to unlock encryption first' }

type Reply = { status: number; body: unknown }

/** The parts of EncryptionController that the client talks to. */
class FakeServer {
  identity: any = null
  unlockMethods: any[] = []
  loginKey: unknown = null
  devices: { id: string; revoked: boolean }[] = []
  /** Fails requests to one path: an answer, or null for no connection. */
  fault: { path: string; reply: Reply | null } | null = null

  get active() {
    return this.devices.filter((device) => !device.revoked)
  }

  private state() {
    const { identity, unlockMethods, loginKey } = this
    return identity ? { identity, unlockMethods, loginKey } : { identity: null, loginKey }
  }

  fetch = async (
    path: string,
    init: { method: string; headers: Record<string, string>; body?: string }
  ) => {
    const body = init.body && JSON.parse(init.body)
    const failing = this.fault?.path === `${init.method} ${path}`
    if (failing && !this.fault!.reply) throw new TypeError('Failed to fetch')
    const reply = failing
      ? this.fault!.reply!
      : this.answer(`${init.method} ${path}`, body, init.headers['X-Chatter-Device'])
    return new Response(JSON.stringify(reply.body), { status: reply.status })
  }

  private answer(request: string, body: any, deviceId?: string): Reply {
    const device = this.active.find(({ id }) => id === deviceId)
    if (request === 'GET /e2ee/identity') return { status: 200, body: this.state() }
    if (request === 'PUT /e2ee/identity') {
      if (body.expectedVersion !== (this.identity?.version ?? 0)) {
        return { status: 409, body: { error: 'Encryption was set up from another tab.' } }
      }
      this.identity = {
        public: body.identity,
        wrappedSecrets: body.wrappedSecrets,
        version: body.expectedVersion + 1,
      }
      this.unlockMethods = body.unlockMethods.map((m: object, i: number) => ({ id: i + 1, ...m }))
      for (const each of this.devices) each.revoked = true
      return { status: 200, body: this.state() }
    }
    if (request === 'GET /e2ee/devices/current') {
      return device ? { status: 200, body: {} } : { status: 428, body: REVOKED }
    }
    if (request === 'POST /e2ee/devices') {
      this.devices.push({ id: body.registration.deviceId, revoked: false })
      return { status: 201, body: { epoch: epochAt(), revokeToken: 'secret' } }
    }
    if (request.startsWith('DELETE /e2ee/devices/') && device) {
      device.revoked = true
      return { status: 200, body: { ok: true } }
    }
    return { status: 404, body: { error: 'Not found' } }
  }
}

const keysFor = (password: string) => derivePasswordKeys(password, USER.passwordId)

/** What a failed attempt says, and its error's class name. */
async function failure(work: Promise<unknown>) {
  try {
    await work
    return null
  } catch (error) {
    return { says: (error as Error).message, wrong: error instanceof modules.WrongSecretError }
  }
}

/** Every record read or written goes through these. */
const records = IDBObjectStore.prototype as any

/** Runs `work` while reading `key` reads `change(key)` instead, or fails if that throws. */
async function withReads<T>(change: (key: string) => string, work: () => Promise<T>) {
  const { get } = records
  records.get = function (key: string) {
    return get.call(this, change(key))
  }
  try {
    return await work()
  } finally {
    records.get = get
  }
}

let modules: Record<string, any>
let server: FakeServer

/** The app opened again. */
const open = (): Promise<any> => modules.E2eeClient.open(USER)
const historyKey = (client: any) => Buffer.from(client.account.historyKey).toString('hex')
/** Whether this browser still has what `setUp` saved. */
async function kept() {
  const store = await modules.Keystore.open(USER.id)
  return store.get('note').catch(() => null)
}
/** What the app says when it's opened again. */
const reopened = () => open().then(({ status }) => status)
/** What a failed attempt says. */
const complaint = (work: Promise<unknown>) => failure(work).then((failed) => failed?.says)

/** An account with encryption on, unlocked by PASSWORD, with something saved here. */
async function setUp() {
  const { publicKey, unlock } = await keysFor(PASSWORD)
  server.loginKey = publicKey
  const client = await open()
  const setup = client.prepareSetup()
  await setup.commit({ passwordUnlock: Uint8Array.from(unlock) })
  await client.forChats().store.put('note', 'still here')
  return { client, recoveryKey: setup.recoveryKey as string, history: historyKey(client) }
}

test.group('Account keys in the browser', (group) => {
  group.setup(async () => {
    // Half a second for each password otherwise; password_keys.spec.ts has the real one.
    const kdf = { ...LOGIN_KDF }
    Object.assign(LOGIN_KDF, { m: 256, t: 1 })
    const hooks = registerHooks({
      resolve(name, context, next) {
        const folder = FOLDERS.find(([prefix]) => name.startsWith(prefix))
        if (folder) name = new URL(`${folder[1]}${name.slice(folder[0].length)}`, ROOT).href
        const own = folder || (name.startsWith('.') && context.parentURL?.includes('/frontend/'))
        return next(own && !/\.[jt]s$/.test(name) ? `${name}.js` : name, context)
      },
    })
    const { fetch, location, setTimeout } = globalThis as any
    const before = { fetch, location, setTimeout }
    Object.assign(globalThis, {
      IDBKeyRange,
      // The time limits on requests would hold the finished run up.
      setTimeout: (work: () => void, ms?: number) => setTimeout(work, ms).unref(),
      location: { pathname: '/chats', search: '', protocol: 'https:' },
    })
    modules = {
      ...(await import(new URL('frontend/lib/e2ee/keystore.js', ROOT).href)),
      ...(await import(new URL('frontend/lib/e2ee/client.js', ROOT).href)),
    }
    return () => {
      hooks.deregister()
      Object.assign(LOGIN_KDF, kdf)
      Object.assign(globalThis, before)
    }
  })

  group.each.setup(() => {
    Object.assign(globalThis, { indexedDB: new IDBFactory() })
    modules.reconnectKeystore()
    server = new FakeServer()
    Object.assign(globalThis, { fetch: server.fetch })
  })

  test('storage that fails once deletes nothing', async ({ assert }) => {
    const { history } = await setUp()

    const hiccup = (key: string) => {
      if (key === `u${USER.id}/account`) throw new DOMException('Hiccup', 'UnknownError')
      return key
    }
    const failed = await withReads(hiccup, () => failure(open()))
    assert.equal(failed?.says, "This device's storage isn't working right now. Try again.")

    const again = await open()
    assert.equal(again.status, 'ready')
    assert.equal(historyKey(again), history)
    assert.equal(await kept(), 'still here')
  })

  test('a record is replaced without the lock, but never made or put under a changed key', async ({
    assert,
  }) => {
    const { client } = await setUp()
    const { store } = client.forChats()

    // Another part of the app has the account's lock, and never lets go here.
    void client.withLock(() => new Promise(() => {}))
    await store.replace('note', 'newer')
    assert.equal(await kept(), 'newer')

    await store.replace('missing', 'made')
    assert.isNull(await store.get('missing'))

    // The PIN was turned on since this store was opened: its key opens nothing now.
    store.pin = !store.pin
    await store.replace('note', 'unreadable')
    assert.equal(await kept(), 'newer')
  })

  test('a storage key that is unreadable for now is not replaced', async ({ assert }) => {
    await setUp()

    // Read as nothing, though it's there: a browser that can't unwrap it.
    const missing = (key: string) => (key === `u${USER.id}/storage-key` ? 'nothing here' : key)
    assert.equal(await withReads(missing, reopened), 'locked')

    assert.equal(await reopened(), 'ready')
    assert.equal(await kept(), 'still here')
  })

  test('local data survives a server without its data, but not being revoked', async ({
    assert,
  }) => {
    await setUp()

    const { identity } = server
    server.identity = null
    assert.equal(await reopened(), 'new')
    assert.equal(await kept(), 'still here')
    server.identity = identity
    assert.equal(await reopened(), 'ready')

    server.devices[0].revoked = true
    assert.equal(await reopened(), 'locked')
    assert.isNull(await kept())
  })

  test('only a wrong password is called wrong', async ({ assert }) => {
    const { history, recoveryKey } = await setUp()
    server.devices[0].revoked = true
    const client = await open()

    assert.deepEqual(await failure(client.unlockWithPassword(OTHER)), {
      says: "That password doesn't match",
      wrong: true,
    })
    assert.lengthOf(server.active, 0)

    const path = 'POST /e2ee/devices'
    server.fault = { path, reply: null }
    const offline = "Can't reach Chatter. Check your connection and try again."
    assert.deepEqual(await failure(client.unlockWithPassword(PASSWORD)), {
      says: offline,
      wrong: false,
    })
    assert.equal(await complaint(client.unlockWithRecoveryKey(recoveryKey)), offline)
    server.fault = { path, reply: { status: 500, body: { message: 'Oops' } } }
    assert.deepEqual(await failure(client.unlockWithPassword(PASSWORD)), {
      says: 'Chatter is having trouble right now. Try again in a moment.',
      wrong: false,
    })
    server.fault = null

    const { put } = records
    records.put = () => {
      throw new DOMException('Full', 'QuotaExceededError')
    }
    const full = await failure(client.unlockWithPassword(PASSWORD)).finally(() => {
      records.put = put
    })
    assert.deepEqual(full, {
      says: 'This device is out of storage. Free up some space, then try again.',
      wrong: false,
    })
    // A device whose keys weren't saved would take one of the account's places.
    assert.lengthOf(server.active, 0)

    await client.unlockWithPassword(PASSWORD)
    assert.equal(client.status, 'ready')
    assert.equal(historyKey(client), history)
    assert.lengthOf(server.active, 1)
  })

  test('a password changed since the app opened is the one that counts', async ({ assert }) => {
    const { client } = await setUp()

    // Changed in Settings or on another device: this client doesn't hear of it.
    const { publicKey, unlock } = await keysFor(OTHER)
    server.loginKey = publicKey

    assert.deepEqual(await client.passwordUnlockFor(OTHER), unlock)
    assert.deepEqual(await failure(client.passwordUnlockFor(PASSWORD)), {
      says: "That isn't your account password",
      wrong: true,
    })
  })

  test('checking the password does not let a reset replace newer keys', async ({ assert }) => {
    const { client } = await setUp()
    const setup = client.prepareSetup()
    const newer = { ...server.identity, version: 2 }
    server.identity = newer

    const passwordUnlock = await client.passwordUnlockFor(PASSWORD)
    const refused = await failure(setup.commit({ passwordUnlock }))
    assert.equal(refused?.says, 'Encryption was set up from another tab.')
    assert.strictEqual(server.identity, newer)
  })

  test('a password set without the old one says that it cannot unlock', async ({ assert }) => {
    const { history, recoveryKey } = await setUp()
    server.devices[0].revoked = true
    const client = await open()

    // Forgotten and set anew: the server drops the old password's copy of the keys.
    const { publicKey } = await keysFor(OTHER)
    server.loginKey = publicKey
    server.unlockMethods = server.unlockMethods.filter(({ kind }) => kind !== 'password')

    const says =
      "That's your password, but it wasn't linked to your encryption keys when it was set, so it can't unlock your messages. Use your recovery key instead."
    assert.deepEqual(await failure(client.unlockWithPassword(OTHER)), { says, wrong: false })
    const proof = { kind: 'password', password: OTHER }
    assert.equal(await complaint(client.prepareNewRecoveryKey(proof)), says)
    assert.equal(
      await complaint(client.unlockWithPassword(PASSWORD)),
      "That password doesn't match"
    )

    await client.unlockWithRecoveryKey(recoveryKey)
    assert.equal(historyKey(client), history)
  })
})
