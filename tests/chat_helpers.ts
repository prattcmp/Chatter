import type { ApiClient } from '@japa/api-client'
import { EPOCHS, generateDevice } from '#shared/e2ee/keys'
import { fromStorable, toStorable } from '#shared/e2ee/storable'
import { ChatClient } from '#shared/chat/client'
import { isGone } from '#shared/chat/protocol'
import type { Anonymous, LocalStore } from '#shared/chat/vault'
import { TestDevice, call } from '#tests/e2ee_helpers'
import env from '#start/env'
import type User from '#models/user'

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
      const response = await call(http, user, null, 'post', '/e2ee/devices', {
        name: 'Another browser',
        registration,
      })
      response.assertStatus(201)
      device = new TestDevice(user, { identity, deviceId: registration.deviceId, secrets })
    } else {
      device = await TestDevice.create(http, user)
    }
    const browser = new TestBrowser(http, device)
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
