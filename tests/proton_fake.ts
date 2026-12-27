/**
 * A fake of Proton's mail API, for the bridge's tests: SRP login (with an
 * optional TOTP step), keys like Proton's (an address key locked by a token
 * encrypted to the user key), labels, messages with attachments, events,
 * import and sending. Sent packages are decrypted here the way Proton would,
 * so tests see what each recipient gets.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import * as openpgp from 'openpgp'
import { SrpServer, keyPassphrase, verifiedModulus } from '#proton/srp'
import { split } from '#proton/crypto'
import type { ProtonMessage, ProtonMessageMetadata } from '#proton/api'

export const SIGNED_MODULUS = `-----BEGIN PGP SIGNED MESSAGE-----
Hash: SHA256

W2z5HBi8RvsfYzZTS7qBaUxxPhsfHJFZpu3Kd6s1JafNrCCH9rfvPLrfuqocxWPgWDH2R8neK7PkNvjxto9TStuY5z7jAzWRvFWN9cQhAKkdWgy0JY6ywVn22+HFpF4cYesHrqFIKUPDMSSIlWjBVmEJZ/MusD44ZT29xcPrOqeZvwtCffKtGAIjLYPZIEbZKnDM1Dm3q2K/xS5h+xdhjnndhsrkwm9U9oyA2wxzSXFL+pdfj2fOdRwuR5nW0J2NFrq3kJjkRmpO/Genq1UW+TEknIWAb6VzJJJA244K/H8cnSx2+nSNZO3bbo6Ys228ruV9A8m6DhxmS+bihN3ttQ==
-----BEGIN PGP SIGNATURE-----
Version: ProtonMail
Comment: https://protonmail.com

wl4EARYIABAFAlwB1j0JEDUFhcTpUY8mAAD8CgEAnsFnF4cF0uSHKkXa1GIa
GO86yMV4zDZEZcDSJo0fgr8A/AlupGN9EdHlsrZLmTA1vhIx+rOgxdEff28N
kvNM7qIK
=q6vu
-----END PGP SIGNATURE-----`

type StoredAttachment = {
  ID: string
  Name: string
  Size: number
  MIMEType: string
  Disposition: string
  Headers: Record<string, string>
  KeyPackets: string
  data: Uint8Array
}

type Stored = Omit<ProtonMessage, 'Attachments'> & { Attachments: StoredAttachment[] }

export type SentPackage = {
  to: string
  type: number
  body: string
  attachments: { name: string; data: Buffer }[]
}

type FakeEvent = {
  EventID: string
  Messages?: { ID: string; Action: number; Message?: ProtonMessageMetadata }[]
  Labels?: { ID: string; Action: number; Label?: unknown }[]
  Refresh?: number
}

export type FakeOptions = {
  username?: string
  password?: string
  email?: string
  totp?: string
  /** Proton's answer to x-pm-appversion: refuse it with this code. */
  refuseAppVersion?: number
  /** Asks for its human check (9001) until solveHumanVerification(). */
  humanVerification?: boolean
  /** The ways the check may be done (default captcha and email). */
  humanVerificationMethods?: string[]
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

/** An attachment as the API shows it: without its encrypted data. */
function withoutData(attachment: StoredAttachment) {
  const shown: Partial<StoredAttachment> = { ...attachment }
  delete shown.data
  return shown as Omit<StoredAttachment, 'data'>
}

/**
 * An account's login and keys, as Proton stores them. Deriving them is slow
 * on purpose (bcrypt, SRP), so each account is made once for all tests.
 */
async function makeAccount(email: string, password: string) {
  const salt = randomBytes(10)
  const keySalt = randomBytes(16)
  const modulus = await verifiedModulus(SIGNED_MODULUS)
  const userKey = await newKey(email)
  const addressKey = await newKey(email)
  const token = randomBytes(32).toString('hex')
  const lock = async (privateKey: openpgp.PrivateKey, passphrase: string) => {
    const locked = await openpgp.encryptKey({ privateKey, passphrase })
    return locked.armor()
  }
  const message = await openpgp.createMessage({ binary: Buffer.from(token) })
  return {
    salt,
    keySalt,
    modulus,
    verifier: SrpServer.verifier(password, salt, modulus),
    userKey,
    addressKey,
    armoredUserKey: await lock(userKey, keyPassphrase(password, b64(keySalt))),
    armoredAddressKey: await lock(addressKey, token),
    addressToken: await openpgp.encrypt({ message, encryptionKeys: userKey.toPublic() }),
    addressTokenSignature: await openpgp.sign({
      message: await openpgp.createMessage({ binary: Buffer.from(token) }),
      signingKeys: userKey,
      detached: true,
    }),
  }
}

async function newKey(email: string) {
  const { privateKey } = await openpgp.generateKey({
    type: 'curve25519',
    userIDs: [{ email }],
    format: 'object',
  })
  return privateKey
}

const accounts = new Map<string, ReturnType<typeof makeAccount>>()

function accountFor(email: string, password: string) {
  const key = `${email} ${password}`
  if (!accounts.has(key)) accounts.set(key, makeAccount(email, password))
  return accounts.get(key)!
}

let graceKey: Promise<openpgp.PrivateKey> | null = null
const friendKey = () => (graceKey ??= newKey('grace@proton.me'))

export class FakeProton {
  readonly username: string
  readonly password: string
  readonly email: string
  readonly addressId = 'addr-1'
  readonly userId = 'user-1'
  private salt!: Uint8Array
  private keySalt!: Uint8Array
  private modulus!: Uint8Array
  private verifier!: Uint8Array
  private srp = new Map<string, SrpServer>()
  private sessions = new Map<
    string,
    { access: string; refresh: string; scope: 'full' | 'twofactor' }
  >()
  userKey!: openpgp.PrivateKey
  addressKey!: openpgp.PrivateKey
  private armoredUserKey!: string
  private armoredAddressKey!: string
  private addressToken!: string
  private addressTokenSignature!: string
  /** Other Proton users, by address (internal recipients). */
  readonly directory = new Map<string, openpgp.PrivateKey>()
  readonly labels = new Map<
    string,
    { ID: string; Name: string; Path: string; Color: string; Type: number; ParentID?: string }
  >()
  readonly messages = new Map<string, Stored>()
  readonly events: FakeEvent[] = []
  readonly sent: SentPackage[] = []
  readonly appVersions = new Set<string>()
  private server!: http.Server
  url!: string
  /** Makes the next request with an access token answer 401 (to test refreshing). */
  expireTokens = false
  /** The token of the human check Proton asked for, until it's passed. */
  verificationToken: string | null = null
  private verificationSolved = false

  /** What the person does on verify.proton.me. */
  solveHumanVerification() {
    this.verificationSolved = true
  }

  constructor(private readonly options: FakeOptions = {}) {
    this.username = options.username ?? 'ada'
    this.password = options.password ?? 'correct horse'
    this.email = options.email ?? 'ada@proton.me'
  }

  async start() {
    Object.assign(this, await accountFor(this.email, this.password))
    this.directory.set('grace@proton.me', await friendKey())

    this.labels.set('folder-work', {
      ID: 'folder-work',
      Name: 'Work',
      Path: 'Work',
      Color: '#fff',
      Type: 3,
    })
    this.labels.set('label-important', {
      ID: 'label-important',
      Name: 'Important',
      Path: 'Important',
      Color: '#fff',
      Type: 1,
    })
    this.events.push({ EventID: 'ev-0' })

    this.server = http.createServer((req, res) => {
      void this.handle(req, res).catch((error: Error) => {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ Code: 2500, Error: error.stack ?? error.message }))
      })
    })
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
    return this
  }

  async stop() {
    this.server.closeAllConnections()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }

  /* --------------------------------- Mail --------------------------------- */

  private event(change: Omit<FakeEvent, 'EventID'>) {
    this.events.push({ EventID: `ev-${this.events.length}`, ...change })
  }

  private metadata(message: Stored): ProtonMessageMetadata {
    const meta: Partial<Stored> = { ...message }
    for (const key of ['Header', 'Body', 'MIMEType', 'Attachments', 'ParsedHeaders'] as const) {
      delete meta[key]
    }
    return { ...(meta as ProtonMessageMetadata), NumAttachments: message.Attachments.length }
  }

  /** Delivers a message to the account, as if someone sent it. */
  async deliver(input: {
    subject: string
    from?: string
    body: string
    html?: boolean
    labels?: string[]
    attachments?: { name: string; type: string; data: Buffer; inline?: boolean }[]
  }) {
    const id = `msg-${randomUUID()}`
    const from = input.from ?? 'grace@example.com'
    const body = (await openpgp.encrypt({
      message: await openpgp.createMessage({ text: input.body }),
      encryptionKeys: this.addressKey.toPublic(),
    })) as string
    const attachments: StoredAttachment[] = []
    for (const file of input.attachments ?? []) {
      const encrypted = (await openpgp.encrypt({
        message: await openpgp.createMessage({ binary: file.data, filename: file.name }),
        encryptionKeys: this.addressKey.toPublic(),
        format: 'binary',
      })) as Uint8Array
      const { keyPackets, dataPacket } = await split(encrypted)
      attachments.push({
        ID: `att-${randomUUID()}`,
        Name: file.name,
        Size: file.data.length,
        MIMEType: file.type,
        Disposition: file.inline ? 'inline' : 'attachment',
        Headers: file.inline ? { 'content-id': `<${file.name}>` } : {},
        KeyPackets: b64(keyPackets),
        data: dataPacket,
      })
    }
    const time = Math.floor(Date.now() / 1000)
    const message: Stored = {
      ID: id,
      AddressID: this.addressId,
      LabelIDs: ['5', ...(input.labels ?? ['0'])],
      ExternalID: `${id}@example.com`,
      Subject: input.subject,
      Sender: { Name: 'Grace', Address: from },
      ToList: [{ Name: 'Ada', Address: this.email }],
      CCList: [],
      BCCList: [],
      ReplyTos: [],
      Flags: 1,
      Time: time,
      Size: input.body.length,
      Unread: 1,
      NumAttachments: attachments.length,
      Header: `From: Grace <${from}>\r\nTo: Ada <${this.email}>\r\nSubject: ${input.subject}\r\nDate: ${new Date(time * 1000).toUTCString()}\r\nMessage-Id: <${id}@example.com>\r\n`,
      Body: body,
      MIMEType: input.html ? 'text/html' : 'text/plain',
      Attachments: attachments,
    }
    this.messages.set(id, message)
    this.event({ Messages: [{ ID: id, Action: 1, Message: this.metadata(message) }] })
    return id
  }

  private update(ids: string[], change: (m: Stored) => void) {
    const messages: FakeEvent['Messages'] = []
    for (const id of ids) {
      const message = this.messages.get(id)
      if (!message) continue
      change(message)
      messages.push({ ID: id, Action: 3, Message: this.metadata(message) })
    }
    if (messages.length) this.event({ Messages: messages })
  }

  private relabel(message: Stored, labelId: string, add: boolean) {
    const exclusive = ['0', '3', '4', '6'].includes(labelId) || this.labels.get(labelId)?.Type === 3
    let labels = message.LabelIDs.filter((l) => l !== labelId)
    if (add) {
      if (exclusive) {
        labels = labels.filter(
          (l) => !(['0', '3', '4', '6', '7', '8'].includes(l) || this.labels.get(l)?.Type === 3)
        )
      }
      labels.push(labelId)
    }
    message.LabelIDs = labels
  }

  /* -------------------------------- Server -------------------------------- */

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const raw = Buffer.concat(chunks)
    const url = new URL(req.url ?? '/', this.url)
    const path = url.pathname
    const method = String(req.headers['x-http-method-override'] ?? req.method)
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const ok = (body: Record<string, unknown> = {}) => send(200, { Code: 1000, ...body })
    const json = () => (raw.length ? JSON.parse(raw.toString('utf8')) : {})
    const form = () =>
      new Response(raw, {
        headers: { 'content-type': String(req.headers['content-type']) },
      }).formData()

    const appVersion = String(req.headers['x-pm-appversion'] ?? '')
    this.appVersions.add(appVersion)
    if (!appVersion) return send(400, { Code: 5001, Error: 'Missing app version' })
    // Proton turns away names that aren't all lowercase.
    const appName = appVersion.split('@')[0]
    if (appName !== appName.toLowerCase()) {
      return send(400, {
        Code: 2001,
        Error: `Application name must be in lowercase, got \`${appName}\``,
      })
    }
    // ...and platforms it doesn't know.
    const platform = appName.split('-')[0]
    if (!['web', 'macos', 'windows', 'linux', 'ios', 'android'].includes(platform)) {
      return send(400, {
        Code: 2001,
        Error: `Platform \`${platform}\` is not valid (in \`${appVersion}\`). Use a platform that will be accepted`,
      })
    }
    // ...and products it doesn't know.
    const product = appName.slice(platform.length + 1)
    if (!['mail', 'bridge', 'calendar', 'drive', 'pass', 'vpn'].includes(product)) {
      return send(400, {
        Code: 2001,
        Error: `Product \`${product}\` is not valid (in \`${appVersion}\`). Use a product that will be accepted`,
      })
    }
    if (this.options.refuseAppVersion) {
      return send(400, {
        Code: this.options.refuseAppVersion,
        Error: 'This version of the app is no longer supported',
      })
    }

    // Login.
    if (path === '/auth/v4/info' && method === 'POST') {
      const session = randomUUID()
      const server = new SrpServer(this.modulus, this.verifier)
      this.srp.set(session, server)
      return ok({
        Version: 4,
        Modulus: SIGNED_MODULUS,
        ServerEphemeral: b64(server.ephemeral),
        Salt: b64(this.salt),
        SRPSession: session,
      })
    }
    if (path === '/auth/v4' && method === 'POST') {
      const body = json()
      const server = this.srp.get(body.SRPSession)
      const proof = server?.verify(
        Buffer.from(body.ClientEphemeral, 'base64'),
        Buffer.from(body.ClientProof, 'base64')
      )
      if (!proof || body.Username !== this.username)
        return send(422, { Code: 8002, Error: 'Incorrect login credentials' })
      if (this.options.humanVerification) {
        const passed =
          this.verificationSolved &&
          this.verificationToken !== null &&
          req.headers['x-pm-human-verification-token'] === this.verificationToken &&
          req.headers['x-pm-human-verification-token-type'] === 'captcha'
        if (!passed) {
          this.verificationToken ??= randomUUID()
          return send(422, {
            Code: 9001,
            Error: 'Human verification required',
            Details: {
              HumanVerificationToken: this.verificationToken,
              HumanVerificationMethods: this.options.humanVerificationMethods ?? [
                'captcha',
                'email',
              ],
            },
          })
        }
      }
      const uid = randomUUID()
      this.sessions.set(uid, {
        access: randomUUID(),
        refresh: randomUUID(),
        scope: this.options.totp ? 'twofactor' : 'full',
      })
      const session = this.sessions.get(uid)!
      return ok({
        'UserID': this.userId,
        'UID': uid,
        'AccessToken': session.access,
        'RefreshToken': session.refresh,
        'ServerProof': b64(proof),
        'Scope': 'full',
        '2FA': { Enabled: this.options.totp ? 1 : 0 },
        'PasswordMode': 1,
      })
    }
    if (path === '/auth/v4/refresh' && method === 'POST') {
      const body = json()
      const session = this.sessions.get(body.UID)
      if (!session || session.refresh !== body.RefreshToken)
        return send(422, { Code: 10013, Error: 'Invalid refresh token' })
      session.access = randomUUID()
      session.refresh = randomUUID()
      return ok({ UID: body.UID, AccessToken: session.access, RefreshToken: session.refresh })
    }

    // Everything else needs a session.
    const uid = String(req.headers['x-pm-uid'] ?? '')
    const session = this.sessions.get(uid)
    const token = String(req.headers.authorization ?? '').replace(/^Bearer /, '')
    if (!session || session.access !== token)
      return send(401, { Code: 401, Error: 'Invalid access token' })
    if (this.expireTokens) {
      this.expireTokens = false
      return send(401, { Code: 401, Error: 'Access token expired' })
    }
    if (path === '/auth/v4/2fa' && method === 'POST') {
      if (json().TwoFactorCode !== this.options.totp)
        return send(422, { Code: 8002, Error: 'Incorrect code' })
      session.scope = 'full'
      return ok()
    }
    if (path === '/auth/v4' && method === 'DELETE') {
      this.sessions.delete(uid)
      return ok()
    }
    if (session.scope !== 'full')
      return send(403, { Code: 9101, Error: 'Two-factor authentication required' })

    const key = (armored: string, extra: Record<string, unknown> = {}) => ({
      ID: extra.ID ?? 'key',
      PrivateKey: armored,
      Primary: 1,
      Active: 1,
      Flags: 3,
      ...extra,
    })
    if (path === '/core/v4/users') {
      return ok({
        User: {
          ID: this.userId,
          Name: this.username,
          DisplayName: 'Ada',
          Email: this.email,
          Keys: [key(this.armoredUserKey, { ID: 'user-key' })],
        },
      })
    }
    if (path === '/core/v4/keys/salts')
      return ok({ KeySalts: [{ ID: 'user-key', KeySalt: b64(this.keySalt) }] })
    if (path === '/core/v4/addresses') {
      return ok({
        Addresses: [
          {
            ID: this.addressId,
            Email: this.email,
            Send: 1,
            Receive: 1,
            Status: 1,
            Type: 1,
            Order: 1,
            DisplayName: 'Ada',
            Keys: [
              key(this.armoredAddressKey, {
                ID: 'addr-key',
                Token: this.addressToken,
                Signature: this.addressTokenSignature,
              }),
            ],
          },
        ],
      })
    }
    if (path === '/core/v4/keys' && method === 'GET') {
      const email = url.searchParams.get('Email') ?? ''
      const friend = this.directory.get(email)
      if (friend)
        return ok({ Keys: [{ Flags: 3, PublicKey: friend.toPublic().armor() }], RecipientType: 1 })
      return ok({ Keys: [], RecipientType: 2 })
    }

    // Labels.
    if (path === '/core/v4/labels' && method === 'GET') {
      const type = Number(url.searchParams.get('Type'))
      return ok({ Labels: [...this.labels.values()].filter((l) => l.Type === type) })
    }
    if (path === '/core/v4/labels' && method === 'POST') {
      const body = json()
      const id = `label-${randomUUID()}`
      const parent = body.ParentID ? this.labels.get(body.ParentID) : null
      const label = {
        ID: id,
        Name: body.Name,
        Path: parent ? `${parent.Path}/${body.Name}` : body.Name,
        Color: body.Color,
        Type: body.Type,
        ParentID: body.ParentID,
      }
      this.labels.set(id, label)
      this.event({ Labels: [{ ID: id, Action: 1, Label: label }] })
      return ok({ Label: label })
    }
    const labelMatch = /^\/core\/v4\/labels\/([^/]+)$/.exec(path)
    if (labelMatch && method === 'PUT') {
      const label = this.labels.get(labelMatch[1])!
      const body = json()
      label.Name = body.Name
      label.Path = body.Name
      this.event({ Labels: [{ ID: label.ID, Action: 2, Label: label }] })
      return ok({ Label: label })
    }
    if (labelMatch && method === 'DELETE') {
      this.labels.delete(labelMatch[1])
      this.event({ Labels: [{ ID: labelMatch[1], Action: 0 }] })
      return ok()
    }

    // Messages.
    if (path === '/mail/v4/messages' && method === 'GET') {
      const body = json()
      const all = [...this.messages.values()].map((m) => this.metadata(m))
      const page = all.slice(body.Page * body.PageSize, (body.Page + 1) * body.PageSize)
      return ok({ Messages: page, Total: all.length })
    }
    if (path === '/mail/v4/messages' && method === 'POST') {
      const body = json().Message
      const id = `draft-${randomUUID()}`
      const draft: Stored = {
        ID: id,
        AddressID: this.addressId,
        LabelIDs: ['1', '8', '5'],
        ExternalID: body.ExternalID ?? null,
        Subject: body.Subject,
        Sender: body.Sender,
        ToList: body.ToList,
        CCList: body.CCList,
        BCCList: body.BCCList,
        ReplyTos: [],
        Flags: 0,
        Time: Math.floor(Date.now() / 1000),
        Size: 100,
        Unread: 0,
        NumAttachments: 0,
        Header: `Subject: ${body.Subject}\r\n`,
        Body: body.Body,
        MIMEType: body.MIMEType,
        Attachments: [],
      }
      this.messages.set(id, draft)
      this.event({ Messages: [{ ID: id, Action: 1, Message: this.metadata(draft) }] })
      return ok({ Message: { ...draft, Attachments: [] } })
    }
    if (path === '/mail/v4/messages/import' && method === 'POST') {
      const data = await form()
      const metadata = JSON.parse(await (data.get('Metadata') as Blob).text())
      const responses = []
      for (const [name, meta] of Object.entries(metadata) as [
        string,
        { LabelIDs: string[]; Unread: number; Flags: number },
      ][]) {
        const literal = Buffer.from(await (data.get(name) as Blob).arrayBuffer()).toString('latin1')
        const headerEnd = literal.indexOf('\r\n\r\n')
        const header = literal.slice(0, headerEnd + 2)
        const armored = literal.slice(
          literal.indexOf('-----BEGIN PGP MESSAGE-----'),
          literal.indexOf('-----END PGP MESSAGE-----') + 25
        )
        const subject = /^Subject: (.*)$/m.exec(header)?.[1]?.trim() ?? ''
        const id = `imported-${randomUUID()}`
        const message: Stored = {
          ID: id,
          AddressID: this.addressId,
          LabelIDs: [...meta.LabelIDs, '5'],
          ExternalID: null,
          Subject: subject,
          Sender: { Name: '', Address: /^From: (.*)$/m.exec(header)?.[1]?.trim() ?? '' },
          ToList: [],
          CCList: [],
          BCCList: [],
          ReplyTos: [],
          Flags: meta.Flags,
          Time: Math.floor(Date.now() / 1000),
          Size: literal.length,
          Unread: meta.Unread as 0 | 1,
          NumAttachments: 0,
          Header: header.replace(/^Content-Type:.*\r\n/im, ''),
          Body: armored,
          MIMEType: 'multipart/mixed',
          Attachments: [],
        }
        this.messages.set(id, message)
        this.event({ Messages: [{ ID: id, Action: 1, Message: this.metadata(message) }] })
        responses.push({ Name: name, Response: { Code: 1000, MessageID: id } })
      }
      return ok({ Responses: responses })
    }
    const action = /^\/mail\/v4\/messages\/(read|unread|label|unlabel|delete)$/.exec(path)
    if (action && method === 'PUT') {
      const body = json() as { IDs: string[]; LabelID?: string }
      if (action[1] === 'delete') {
        for (const id of body.IDs) this.messages.delete(id)
        this.event({ Messages: body.IDs.map((ID) => ({ ID, Action: 0 })) })
        return ok()
      }
      this.update(body.IDs, (m) => {
        if (action[1] === 'read') m.Unread = 0
        if (action[1] === 'unread') m.Unread = 1
        if (action[1] === 'label') this.relabel(m, body.LabelID!, true)
        if (action[1] === 'unlabel') this.relabel(m, body.LabelID!, false)
      })
      return ok({ Responses: body.IDs.map((ID) => ({ ID, Response: { Code: 1000 } })) })
    }
    const messageMatch = /^\/mail\/v4\/messages\/([^/]+)$/.exec(path)
    if (messageMatch && method === 'GET') {
      const message = this.messages.get(messageMatch[1])
      if (!message) return send(422, { Code: 2501, Error: 'Message does not exist' })
      return ok({
        Message: { ...message, Attachments: message.Attachments.map(withoutData) },
      })
    }
    if (messageMatch && method === 'POST') return this.sendDraft(messageMatch[1], json(), ok, send)

    // Attachments.
    if (path === '/mail/v4/attachments' && method === 'POST') {
      const data = await form()
      const draft = this.messages.get(String(data.get('MessageID')))!
      const attachment: StoredAttachment = {
        ID: `att-${randomUUID()}`,
        Name: String(data.get('Filename')),
        Size: 0,
        MIMEType: String(data.get('MIMEType')),
        Disposition: String(data.get('Disposition')),
        Headers: {},
        KeyPackets: b64(new Uint8Array(await (data.get('KeyPackets') as Blob).arrayBuffer())),
        data: new Uint8Array(await (data.get('DataPacket') as Blob).arrayBuffer()),
      }
      draft.Attachments.push(attachment)
      const shown = withoutData(attachment)
      return ok({ Attachment: shown })
    }
    const attachmentMatch = /^\/mail\/v4\/attachments\/([^/]+)$/.exec(path)
    if (attachmentMatch && method === 'GET') {
      for (const message of this.messages.values()) {
        const found = message.Attachments.find((a) => a.ID === attachmentMatch[1])
        if (found) {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
          return res.end(Buffer.from(found.data))
        }
      }
      return send(404, { Code: 2501, Error: 'No attachment' })
    }

    // Events.
    if (path === '/core/v4/events/latest') return ok({ EventID: this.events.at(-1)!.EventID })
    const eventMatch = /^\/core\/v4\/events\/([^/]+)$/.exec(path)
    if (eventMatch) {
      const index = this.events.findIndex((e) => e.EventID === eventMatch[1])
      const next = this.events[index + 1]
      if (!next) return ok({ EventID: eventMatch[1], More: 0 })
      return ok({ ...next, More: index + 2 < this.events.length ? 1 : 0 })
    }

    return send(404, { Code: 404, Error: `No route ${method} ${path}` })
  }

  /** What Proton does with send packages: each recipient's copy, decrypted. */
  private async sendDraft(
    id: string,
    body: {
      Packages: {
        Addresses: Record<
          string,
          { Type: number; BodyKeyPacket?: string; AttachmentKeyPackets?: Record<string, string> }
        >
        Body: string
        BodyKey?: { Key: string; Algorithm: string }
        AttachmentKeys?: Record<string, { Key: string; Algorithm: string }>
      }[]
    },
    ok: (body?: Record<string, unknown>) => void,
    send: (status: number, body: unknown) => void
  ) {
    const draft = this.messages.get(id)
    if (!draft) return send(422, { Code: 2501, Error: 'No draft' })
    for (const pkg of body.Packages) {
      for (const [to, recipient] of Object.entries(pkg.Addresses)) {
        let sessionKey: { data: Uint8Array; algorithm: string }
        const friend = this.directory.get(to)
        if (recipient.Type === 1) {
          if (!friend || !recipient.BodyKeyPacket)
            return send(422, { Code: 2001, Error: `Internal package for ${to} has no key` })
          const [key] = await openpgp.decryptSessionKeys({
            message: await openpgp.readMessage({
              binaryMessage: Buffer.from(recipient.BodyKeyPacket, 'base64'),
            }),
            decryptionKeys: friend,
          })
          sessionKey = { data: key.data, algorithm: key.algorithm! }
        } else {
          if (!pkg.BodyKey)
            return send(422, { Code: 2001, Error: `Clear package for ${to} has no body key` })
          sessionKey = {
            data: Buffer.from(pkg.BodyKey.Key, 'base64'),
            algorithm: pkg.BodyKey.Algorithm,
          }
        }
        const { data } = await openpgp.decrypt({
          message: await openpgp.readMessage({ binaryMessage: Buffer.from(pkg.Body, 'base64') }),
          sessionKeys: sessionKey as openpgp.SessionKey,
          format: 'utf8',
        })
        const attachments: SentPackage['attachments'] = []
        for (const attachment of draft.Attachments) {
          let key: { data: Uint8Array; algorithm: string }
          if (recipient.Type === 1) {
            const packet = recipient.AttachmentKeyPackets?.[attachment.ID]
            if (!packet) return send(422, { Code: 2001, Error: `No attachment key for ${to}` })
            const [k] = await openpgp.decryptSessionKeys({
              message: await openpgp.readMessage({ binaryMessage: Buffer.from(packet, 'base64') }),
              decryptionKeys: friend!,
            })
            key = { data: k.data, algorithm: k.algorithm! }
          } else {
            const clear = pkg.AttachmentKeys?.[attachment.ID]
            if (!clear) return send(422, { Code: 2001, Error: 'No clear attachment key' })
            key = { data: Buffer.from(clear.Key, 'base64'), algorithm: clear.Algorithm }
          }
          const decrypted = await openpgp.decrypt({
            message: await openpgp.readMessage({ binaryMessage: attachment.data }),
            sessionKeys: key as openpgp.SessionKey,
            format: 'binary',
          })
          attachments.push({
            name: attachment.Name,
            data: Buffer.from(decrypted.data as Uint8Array),
          })
        }
        this.sent.push({ to, type: recipient.Type, body: String(data), attachments })
      }
    }
    draft.LabelIDs = ['2', '7', '5']
    draft.Flags = 2
    this.event({ Messages: [{ ID: id, Action: 2, Message: this.metadata(draft) }] })
    return ok({ Sent: { ...draft, Attachments: [] } })
  }
}
