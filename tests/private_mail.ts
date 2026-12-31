import type { AddressInfo, Socket } from 'node:net'
import tls from 'node:tls'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import { type Bytes, randomBytes, toB64 } from '#shared/e2ee/bytes'
import { type JobResults, type MailboxAccess, runMailJob } from '#shared/mail/device/jobs'
import { movedByThen } from '#shared/mail/device/sync'
import { type Around, PrivateMail } from '#shared/mail/private/core'
import { mergeRecords } from '#shared/mail/private/records'
import { PrivateSettings } from '#shared/mail/private/settings'
import { type Sender, Writing } from '#shared/mail/private/writing'
import { type MailVaultKeys, keysToText, mailVaultKeys } from '#shared/mail/vault/seal'
import { type Kept, MailVault, type Row, type VaultStore } from '#shared/mail/vault/vault'
import { signedPasses } from '#tests/chat_helpers'
import { nodeHost, testCertificate } from '#tests/device_host'

/** Words that are in the test mail, and must be nowhere in the database. */
export const SECRETS = [
  'Quarterly secret',
  'the treasure is under the oak',
  'grace@example.org',
  'ada@example.com',
  'Grace Hopper',
  'map-of-the-garden.txt',
  'dig here',
  'secret-id-1@example.org',
  'leave@list.example',
  'testpass',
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

/** A device's own copy, that outlasts the app being closed. */
export class MemoryVaultStore implements VaultStore {
  kept: Kept | null = null
  blobs = new Map<string, Uint8Array>()

  async load() {
    return this.kept && structuredClone(this.kept)
  }

  async save(rows: Row[], seq: number, syncedAt: number, whole = false) {
    const all = new Map(whole ? [] : this.kept?.rows.map((row) => [row.id, row]))
    for (const row of structuredClone(rows)) all.set(row.id, row)
    this.kept = { rows: [...all.values()], seq, syncedAt }
  }

  async blob(id: string) {
    return this.blobs.get(id) ?? null
  }

  async keepBlob(id: string, sealed: Uint8Array) {
    this.blobs.set(id, sealed)
  }

  async dropBlobs(ids: string[]) {
    for (const id of ids) this.blobs.delete(id)
  }
}

class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: { error?: string }
  ) {
    super(`${status} ${body.error}`)
  }
}

type Before = (operation: string, body: any) => void | Promise<void>

// Nothing else moves mail in these tests, but where they say so.
movedByThen.after = 0

/** One of Ada's devices: her vault as it has it, and what she does in the Email tab there. */
export class PrivateDevice {
  vault!: MailVault
  mail!: PrivateMail
  writing!: Writing
  settings!: PrivateSettings
  readonly store = new MemoryVaultStore()
  /** What it asked of the server. */
  readonly requests: { operation: string; body: any }[] = []
  /** Runs before each request: throw, and it never gets there. */
  before: Before | null = null
  /** Runs once it's done, before the answer is back: throw, and the answer is lost. */
  after: Before | null = null

  private constructor(
    readonly keys: MailVaultKeys,
    private around: Partial<Around>,
    private senders: () => Sender[]
  ) {}

  /** The first one of someone's makes the vault. `sameAs`: another of theirs. */
  static async open(sameAs?: PrivateDevice, around: Partial<Around> = {}): Promise<PrivateDevice> {
    const keys = sameAs?.keys ?? mailVaultKeys(randomBytes(32) as Bytes)
    const device: PrivateDevice = new PrivateDevice(keys, around, () =>
      device.settings.mailboxes().map((box) => ({ ...box, canSend: true }))
    )
    if (!sameAs) {
      const [pass] = await signedPasses(1)
      await device.ask('vault/create', { id: keys.id, token: keys.token, pass })
    }
    await device.reload()
    await device.vault.sync()
    return device
  }

  /** Closes the app, and opens it again. */
  async reload() {
    this.vault = await MailVault.open(this.keys, this.store, this.ask, mergeRecords)
    this.mail = new PrivateMail(this.vault, { fullName: () => 'Ada Lovelace', ...this.around })
    this.writing = new Writing(this.mail, this.senders)
    this.settings = new PrivateSettings(this.mail)
  }

  ask = async <T>(operation: string, body: object): Promise<T> => {
    await this.before?.(operation, body)
    this.requests.push({ operation, body })
    const response = await fetch(`http://${env.get('HOST')}:${env.get('PORT')}/m/${operation}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = (await response.json()) as any
    if (!response.ok) throw new RequestError(response.status, data)
    await this.after?.(operation, body)
    return data
  }

  sync = () => this.vault.sync()

  /** A turn at a mailbox. */
  async turn(
    account: number,
    access: MailboxAccess,
    options: {
      older?: boolean
      inbox?: boolean
      open?: string
      until?: number
      onlySend?: boolean
    } = {}
  ): Promise<JobResults['turn']> {
    const job = {
      ...{ kind: 'turn' as const, access, vault: keysToText(this.keys), ...options },
      mailbox: this.vault.nameOf(account)!,
    }
    const { result } = await runMailJob(nodeHost().host, async () => this.vault, {}, job)
    return result
  }

  subjects = (folder: Parameters<PrivateMail['list']>[0]['folder']) =>
    this.mail.list({ folder }).messages.map(({ subject }) => subject)

  /** The first message with a subject. */
  find(subject: string) {
    const found = [...this.mail.shown.messages()].find(([, m]) => m.subject === subject)
    if (!found) throw new Error(`No ${subject}`)
    return this.mail.shown.item(found)
  }
}

/** Where a mail server can go wrong with a message. */
type Trouble = 'at DATA' | 'after taking it' | 'refuses it' | null

/** An SMTP server that keeps what it was given in full, and can drop the line at any point. */
export async function smtpWithTrouble() {
  const taken: string[] = []
  const envelopes: string[][] = []
  const sockets = new Set<Socket>()
  const state = { trouble: null as Trouble, onData: async () => {} }
  const running = tls.createServer(testCertificate, (socket) => {
    sockets.add(socket)
    let message: string | null = null
    let held = ''
    let to: string[] = []
    socket.on('error', () => undefined)
    socket.write('220 hi\r\n')
    const read = async (data: string) => {
      held += data
      for (;;) {
        if (message !== null) {
          const end = held.indexOf('\r\n.\r\n')
          if (end < 0) return
          message = held.slice(0, end)
          held = held.slice(end + 5)
          if (state.trouble === 'refuses it') {
            socket.write('550 5.7.1 That looks like spam\r\n')
          } else {
            taken.push(message)
            envelopes.push(to)
            if (state.trouble === 'after taking it') return void socket.destroy()
            socket.write('250 taken\r\n')
          }
          message = null
          to = []
          continue
        }
        const end = held.indexOf('\r\n')
        if (end < 0) return
        const line = held.slice(0, end)
        held = held.slice(end + 2)
        if (line === 'DATA') {
          await state.onData()
          if (state.trouble === 'at DATA') return void socket.destroy()
          message = ''
          socket.write('354 go on\r\n')
        } else if (line.startsWith('EHLO')) socket.write('250-hi\r\n250 AUTH PLAIN\r\n')
        else if (line.startsWith('AUTH')) socket.write('235 ok\r\n')
        else {
          if (line.startsWith('RCPT')) to.push(/<(.*)>/.exec(line)![1])
          socket.write('250 ok\r\n')
        }
      }
    }
    let reading: Promise<unknown> = Promise.resolve()
    socket.on('data', (data) => {
      reading = reading.then(() => read(data.toString('latin1')))
    })
  })
  await new Promise<void>((resolve) => running.listen(0, '127.0.0.1', resolve))
  const { port } = running.address() as AddressInfo
  return {
    ...{ taken, envelopes, state, port },
    close() {
      for (const socket of sockets) socket.destroy()
      running.close()
    },
  }
}

/** How a device signs in to the test servers. */
export const accessTo = (imap: { port: number }, smtp: { port: number }): MailboxAccess => ({
  incoming: { host: 'localhost', port: imap.port, secure: false },
  outgoing: { host: 'localhost', port: smtp.port, secure: true },
  login: { user: 'testuser', password: 'testpass' },
})

export const aRandomId = () => toB64(randomBytes(32))
