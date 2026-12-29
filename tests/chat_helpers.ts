import { constants, randomBytes, sign } from 'node:crypto'
import type { ApiClient } from '@japa/api-client'
import { EPOCHS, generateDevice } from '#shared/e2ee/keys'
import { fromStorable, toStorable } from '#shared/e2ee/storable'
import { ChatClient } from '#shared/chat/client'
import { isGone } from '#shared/chat/protocol'
import type { Anonymous, LocalStore } from '#shared/chat/vault'
import { api } from '#tests/api'
import { TestDevice } from '#tests/e2ee_helpers'
import env from '#start/env'
import { DateTime } from 'luxon'
import User from '#models/user'
import PassService, { type Pass } from '#services/pass_service'

/** IndexedDB stand-in: values are copied, as they would be. */
export class MemoryStore implements LocalStore {
  readonly data = new Map<string, string>()

  async get<T>(key: string) {
    const value = this.data.get(key)
    return value === undefined ? null : fromStorable<T>(value)
  }

  async put(key: string, value: unknown) {
    this.data.set(key, toStorable(value))
  }

  async delete(key: string) {
    this.data.delete(key)
  }
}

/**
 * Passes signed directly with the server's key. Blinding them as a browser
 * does takes a few hundred milliseconds of pure-JS RSA per browser, so
 * test browsers start with a stock; tests/functional/mailboxes.spec.ts
 * covers the real, blinded way. The same ones go round, more than any test
 * uses: what was spent is forgotten when the database is emptied.
 */
const PASS_RING_SIZE = 600
let passRing: Pass[] = []
let nextPass = 0

export async function signedPasses(count: number): Promise<Pass[]> {
  const key = await PassService['current']()
  if (passRing[0]?.keyId !== key.id) passRing = []
  return Array.from({ length: count }, () => {
    const slot = nextPass++ % PASS_RING_SIZE
    if (passRing[slot]) return passRing[slot]
    const message = randomBytes(64)
    const signature = sign('sha384', message, {
      key: key.privateKey,
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: 48,
    })
    passRing[slot] = {
      keyId: key.id,
      message: message.toString('base64url'),
      signature: signature.toString('base64url'),
    }
    return passRing[slot]
  })
}

/** Enough that most tests never fetch more (the client tops up below 8). */
const STARTING_PASSES = 40

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

/** One browser of `user`, running the real chat client. */
export class TestBrowser {
  readonly store = new MemoryStore()
  /** What it sent without an account. */
  readonly requests: { operation: string; body: any }[] = []
  offline = false
  /** Moves this browser's clock ahead (ms), for schedules. */
  offset = 0
  chat!: ChatClient

  private constructor(
    private readonly http: ApiClient,
    readonly device: TestDevice
  ) {}

  /** A new account's first browser, or another one with the same keys. */
  static async open(http: ApiClient, user: User, sameAs?: TestBrowser) {
    let device: TestDevice
    if (sameAs) {
      const { identity } = sameAs.device.local
      const { registration, secrets } = generateDevice(identity, EPOCHS)
      const response = await api(http, user).post('/e2ee/devices', {
        name: 'Another browser',
        registration,
      })
      response.assertStatus(201)
      device = new TestDevice(user, { identity, deviceId: registration.deviceId, secrets })
    } else {
      device = await TestDevice.create(http, user)
    }
    const browser = new TestBrowser(http, device)
    await browser.store.put('passes', await signedPasses(STARTING_PASSES))
    await browser.reload()
    return browser
  }

  /** Starts over from what's stored, like reloading the page. */
  async reload() {
    this.chat = await ChatClient.open({
      account: this.device.local,
      accountName: this.device.user.fullName ?? '',
      store: this.store,
      anonymous: this.anonymous,
      now: () => Date.now() + this.offset,
      spread: () => 0,
      signedIn: async (method, path, body) => {
        if (this.offline) throw new TypeError('offline')
        const verb = method === 'GET' ? 'get' : 'post'
        const response = await this.device.call(this.http, verb, path, body)
        if (response.status() >= 400) throw new RequestError(response.status(), path)
        return response.body()
      },
    })
  }

  anonymous: Anonymous = async (operation, body) => {
    if (this.offline) throw new TypeError('offline')
    this.requests.push({ operation, body })
    const response = await fetch(`http://${env.get('HOST')}:${env.get('PORT')}/m/${operation}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = (await response.json()) as any
    if (!response.ok) throw new RequestError(response.status, `${operation}: ${data.error}`)
    return data
  }

  /** The texts in a chat, as "name: text" under everyone's current names. */
  transcript(chatId: string) {
    const names = new Map(this.chat.people(chatId).map((p) => [p.memberId, p.name]))
    return this.chat
      .messages(chatId)
      .filter((m) => m.payload.type === 'text' && !isGone(m.payload))
      .map((m) => `${names.get(m.memberId) ?? 'me'}: ${m.payload.body}`)
  }
}

/** An account named "Ada Full", ada@example.com. */
export const person = (name: string, extra: Partial<User> = {}) =>
  User.create({
    email: `${name.toLowerCase()}@example.com`,
    fullName: `${name} Full`,
    emailVerifiedAt: DateTime.now(),
    ...extra,
  })

/** That person's first browser. */
export const browserOf = async (client: ApiClient, name: string, extra: Partial<User> = {}) =>
  TestBrowser.open(client, await person(name, extra))

/** The same, having caught up once, as the app does on opening. */
export async function caughtUp(client: ApiClient, name: string, extra: Partial<User> = {}) {
  const browser = await browserOf(client, name, extra)
  await browser.chat.catchUp()
  return browser
}

/** How a chat names that person when it's started. */
export function to(name: string) {
  const address = `${name.toLowerCase()}@example.com`
  return { address, label: address }
}
