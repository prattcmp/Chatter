import { createHash } from 'node:crypto'
import type { ApiClient } from '@japa/api-client'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import MailDevice from '#models/mail/mail_device'
import type User from '#models/user'
import { randomBytes, toB64 } from '#shared/e2ee/bytes'
import {
  type ItemKeys,
  type MailKeys,
  type Seal,
  type SealedBody,
  type SealedHead,
  type SealedMeta,
  type SealedText,
  deriveMailKeys,
  itemKey,
  openBatchKey,
  openJson,
  signMailKey,
} from '#shared/e2ee/mail'
import type { Chatter } from '#shared/mail/device/courier_api'
import type { SealingKeys } from '#shared/mail/device/seal_message'
import type { SealedFile, SealedMessage } from '#shared/mail/sealed'
import { TestDevice, call } from '#tests/e2ee_helpers'

/** Words that are in the test mail, and must be nowhere in the database once it's sealed. */
export const SECRETS = [
  'Quarterly secret',
  'the treasure is under the oak',
  'grace@example.org',
  'Grace Hopper',
  'map-of-the-garden.txt',
  'dig here',
  'secret-id-1@example.org',
  'leave@list.example',
]

export const secretMail = (extra: string[] = []) =>
  [
    'From: Grace Hopper <grace@example.org>',
    'To: Ada <ada@example.com>',
    'Subject: Quarterly secret',
    'Message-ID: <secret-id-1@example.org>',
    `Date: ${new Date().toUTCString()}`,
    'List-Unsubscribe: <mailto:leave@list.example>',
    ...extra,
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="b"',
    '',
    '--b',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>the treasure is <b>under the oak</b></p>',
    '--b',
    'Content-Type: text/plain; name="map-of-the-garden.txt"',
    'Content-Disposition: attachment; filename="map-of-the-garden.txt"',
    '',
    'dig here',
    '--b--',
  ].join('\r\n')

/** Everything the database holds, as text (blobs too). */
export async function databaseText() {
  const tables: { name: string }[] = await db
    .from('sqlite_master')
    .where('type', 'table')
    .whereNot('name', 'like', 'sqlite_%')
    .select('name')
  let text = ''
  for (const { name } of tables) {
    for (const row of await db.from(name)) {
      for (const value of Object.values(row)) {
        text += `${Buffer.isBuffer(value) ? value.toString('latin1') : String(value)}\n`
      }
    }
  }
  return text
}

export const leaked = async () => {
  const text = await databaseText()
  return SECRETS.filter((secret) => text.includes(secret))
}

/** One of someone's devices: it has their keys, and opens what the server hands it. */
export class Phone {
  readonly keys: MailKeys
  /** All it needs for sealing mail, even while it's locked. */
  readonly sealing: SealingKeys

  private constructor(
    readonly user: User,
    private readonly device: TestDevice
  ) {
    const historyKey = randomBytes(32)
    this.keys = deriveMailKeys(historyKey)
    this.sealing = { publicKey: this.keys.public, hashKey: this.keys.hashKey }
  }

  static async create(client: ApiClient, user: User) {
    return new Phone(user, await TestDevice.create(client, user))
  }

  /** The same person after resetting their encryption: new keys, the same account. */
  reset() {
    return new Phone(this.user, this.device)
  }

  turnOn(client: ApiClient, options: object = {}) {
    return call(client, this.user, null, 'put', '/api/mail/encryption', {
      publicKey: this.keys.public,
      signature: signMailKey(
        this.device.local.identity.secrets,
        String(this.user.id),
        this.keys.public
      ),
      ...options,
    })
  }

  item(seal: Seal) {
    return itemKey(openBatchKey(this.keys, seal.key), seal.salt)
  }

  async head(message: { sealed: Seal & { head: string } }) {
    return openJson<SealedHead>(this.item(message.sealed), 'head', message.sealed.head)
  }

  async open(message: { sealed: SealedMessage }) {
    const { sealed } = message
    const item = this.item(sealed)
    return {
      ...(await openJson<SealedHead>(item, 'head', sealed.head)),
      ...(await openJson<SealedText>(item, 'text', sealed.text)),
      ...(await openJson<SealedBody>(item, 'body', sealed.body)),
      files: await Promise.all(sealed.files.map((file) => this.file(file))),
    }
  }

  /** What a list would show for it. */
  async listedAs(message: { sealed: Seal & { head: string } }) {
    const { subject } = await this.head(message)
    return subject
  }

  async subjectOf(message: { sealed: SealedMessage }) {
    const { subject } = await this.open(message)
    return subject
  }

  async fileNameIn(message: { sealed: SealedMessage }) {
    const { files } = await this.open(message)
    return files[0].filename
  }

  file(file: SealedFile) {
    return openJson<SealedMeta>(this.item(file.sealed), 'meta', file.sealed.meta)
  }

  /** What goes along when the server has to read this message. */
  release(message: { sealed: SealedMessage }): ItemKeys {
    return {
      message: toB64(this.item(message.sealed)),
      files: Object.fromEntries(
        message.sealed.files.map((file) => [file.id, toB64(this.item(file.sealed))])
      ),
    }
  }

  async show(client: ApiClient, id: number) {
    const response = await call(client, this.user, null, 'get', `/api/mail/messages/${id}`)
    response.assertStatus(200)
    return response.body().message
  }
}

/** The key a phone fetches with (MailDeviceService.keep hands these out). */
export async function deviceKey(user: User) {
  const key = toB64(randomBytes(32))
  await MailDevice.create({
    userId: user.id,
    keyHash: createHash('sha256').update(key).digest('hex'),
    expiresAt: DateTime.now().plus({ days: 90 }),
  })
  return key
}

/** What the iPhone app asks Chatter with: only the key, nothing of the session. */
export function chatterWith(client: ApiClient, key: string): Chatter {
  return {
    async request(method, path, body) {
      const verb = method.toLowerCase() as 'get' | 'post' | 'put'
      const request = client[verb](path).header('authorization', `Bearer ${key}`).accept('json')
      const response = await (body === undefined ? request : request.json(body as object))
      return { status: response.status(), body: response.body() }
    },
    async upload(path, bytes) {
      const response = await client
        .post(path)
        .header('authorization', `Bearer ${key}`)
        .accept('json')
        .file('file', Buffer.from(bytes), { filename: 'file' })
      return { status: response.status(), body: response.body() }
    },
  }
}
