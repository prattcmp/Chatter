import type { ApiClient } from '@japa/api-client'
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
import type { SealedFile, SealedMessage } from '#shared/mail/sealed'
import { api } from '#tests/api'
import { TestDevice } from '#tests/e2ee_helpers'
import { SECRETS as WORDS, databaseText } from '#tests/private_mail'

/** What's in the test mail, but for the mailbox's own address, which the server knows here. */
export const SECRETS = WORDS.filter((word) => word !== 'ada@example.com' && word !== 'testpass')

export const leaked = async () => {
  const text = await databaseText()
  return SECRETS.filter((secret) => text.includes(secret))
}

/** One of someone's devices: it has their keys, and opens what the server hands it. */
export class Phone {
  readonly keys: MailKeys

  private constructor(
    readonly user: User,
    private readonly device: TestDevice
  ) {
    const historyKey = randomBytes(32)
    this.keys = deriveMailKeys(historyKey)
  }

  static async create(client: ApiClient, user: User) {
    return new Phone(user, await TestDevice.create(client, user))
  }

  /** The same person after resetting their encryption: new keys, the same account. */
  reset() {
    return new Phone(this.user, this.device)
  }

  turnOn(client: ApiClient, options: object = {}) {
    return api(client, this.user).put('/api/mail/encryption', {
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
    const response = await api(client, this.user).get(`/api/mail/messages/${id}`)
    response.assertStatus(200)
    return response.body().message
  }
}
