/**
 * A small client for Proton's mail API: the calls the bridge makes, with
 * the session's tokens refreshed when they expire. Endpoints and shapes
 * follow github.com/ProtonMail/go-proton-api (MIT).
 *
 * x-pm-appversion is `<platform>-<product>@<version>` (APP_VERSION by
 * default, PROTON_APP_VERSION on the server to change it). Proton checks
 * each part: all lowercase, a platform it knows (not `other`), and a product
 * it knows (not a name of our own). So the platform is the system the
 * bridge really runs on and the product is `bridge`: Proton's own IMAP/SMTP
 * bridge, the client whose API (go-proton-api) this one follows. The owner
 * chose that once Proton refused a name of Chatter's own.
 *
 * The version is a real Proton Bridge release. When Proton stops accepting
 * it (code 5003), logins fail with that reason until BRIDGE_VERSION is
 * raised. A paid plan may also be required (10004).
 */
import { proofsForLogin } from './srp.js'

export const DEFAULT_API_URL = 'https://mail.proton.me/api'

/** The Proton Bridge release named in x-pm-appversion. */
export const BRIDGE_VERSION = '3.27.3'

/** Proton's names for the systems Node runs on; others count as linux. */
export function protonPlatform(platform: NodeJS.Platform = process.platform) {
  if (platform === 'darwin') return 'macos'
  if (platform === 'win32') return 'windows'
  return 'linux'
}

export const APP_VERSION = `${protonPlatform()}-bridge@${BRIDGE_VERSION}`

/* ---------------------------------- Types --------------------------------- */

export type Bool = 0 | 1
export type ProtonAddressEntry = { Name: string; Address: string }

export type ProtonKey = {
  ID: string
  PrivateKey: string
  Token?: string | null
  Signature?: string | null
  Primary: Bool
  Active: Bool
  Flags?: number
}

export type ProtonUser = {
  ID: string
  Name: string
  DisplayName: string
  Email: string
  Keys: ProtonKey[]
}

export type ProtonAddress = {
  ID: string
  Email: string
  Send: Bool
  Receive: Bool
  Status: number
  Type: number
  Order: number
  DisplayName: string
  Keys: ProtonKey[]
}

/** Type: 1 label, 2 contact group, 3 folder, 4 system. */
export type ProtonLabel = {
  ID: string
  ParentID?: string
  Name: string
  Path: string
  Color: string
  Type: number
}

export type ProtonMessageMetadata = {
  ID: string
  AddressID: string
  LabelIDs: string[]
  ExternalID?: string | null
  Subject: string
  Sender: ProtonAddressEntry
  ToList: ProtonAddressEntry[]
  CCList: ProtonAddressEntry[]
  BCCList: ProtonAddressEntry[]
  ReplyTos: ProtonAddressEntry[]
  Flags: number
  Time: number
  Size: number
  Unread: Bool
  IsReplied?: Bool
  IsRepliedAll?: Bool
  IsForwarded?: Bool
  NumAttachments: number
}

export type ProtonAttachment = {
  ID: string
  Name: string
  Size: number
  MIMEType: string
  Disposition: 'inline' | 'attachment' | string
  Headers?: Record<string, string | string[]>
  KeyPackets: string
  Signature?: string
}

export type ProtonMessage = ProtonMessageMetadata & {
  Header: string
  ParsedHeaders?: Record<string, string | string[]>
  Body: string
  MIMEType: string
  Attachments: ProtonAttachment[]
}

export type ProtonEvent = {
  EventID: string
  More?: Bool
  Refresh?: number
  Messages?: { ID: string; Action: number; Message?: ProtonMessageMetadata }[]
  Labels?: { ID: string; Action: number; Label?: ProtonLabel }[]
  Addresses?: { ID: string; Action: number; Address?: ProtonAddress }[]
  User?: ProtonUser
}

/** The session the API hands out; saved so the bridge survives a restart. */
export type ProtonAuth = {
  UID: string
  AccessToken: string
  RefreshToken: string
}

export type AuthResponse = ProtonAuth & {
  'UserID': string
  'ServerProof': string
  'Scope': string
  '2FA': { Enabled: number }
  'PasswordMode': number
}

/* --------------------------------- Errors --------------------------------- */

export const CODES = {
  appVersionBad: 5003,
  passwordWrong: 8002,
  humanVerification: 9001,
  paidPlanRequired: 10004,
  refreshInvalid: 10013,
} as const

export class ProtonApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: number,
    message: string,
    readonly details?: unknown
  ) {
    super(message)
    this.name = 'ProtonApiError'
  }

  /** The reason in plain words, for people setting up the account. */
  get plain() {
    switch (this.code) {
      case CODES.appVersionBad:
        return 'Proton refused this app version. Chatter needs an update before it can reach Proton again.'
      case CODES.paidPlanRequired:
        return 'Proton only allows IMAP/SMTP access on paid plans.'
      case CODES.humanVerification:
        return 'Proton wants to check you are human. Sign in to the account again here to do its check.'
      case CODES.passwordWrong:
        return 'Wrong Proton username or password.'
      default:
        return this.message
    }
  }

  /** On code 9001: the token for Proton's check and the ways it offers to do it. */
  get humanVerification(): { token: string; methods: string[] } | null {
    if (this.code !== CODES.humanVerification) return null
    const details = (this.details ?? {}) as {
      HumanVerificationToken?: unknown
      HumanVerificationMethods?: unknown
    }
    if (typeof details.HumanVerificationToken !== 'string') return null
    const methods = Array.isArray(details.HumanVerificationMethods)
      ? details.HumanVerificationMethods.filter((m): m is string => typeof m === 'string')
      : []
    return { token: details.HumanVerificationToken, methods }
  }
}

/** A finished check, sent with the sign-in that asked for it. */
export type HumanVerification = { token: string; type: string }

/**
 * Proton's own page for its check (a CAPTCHA), as Proton Bridge opens it:
 * the person does it in their browser, then the sign-in is tried again with
 * the same token.
 */
export function humanVerificationUrl(token: string) {
  return `https://verify.proton.me/?methods=captcha&token=${encodeURIComponent(token)}`
}

/** The session ended (refresh refused): the account must sign in again. */
export class ProtonSignedOut extends Error {
  constructor() {
    super('Proton signed this bridge out. Sign in to the account again.')
    this.name = 'ProtonSignedOut'
  }
}

/* --------------------------------- Client --------------------------------- */

export type ClientOptions = {
  baseUrl?: string
  appVersion?: string
  /** Called with new tokens after each refresh, to save them. */
  onAuth?: (auth: ProtonAuth) => void | Promise<void>
  fetch?: typeof fetch
}

type Body = Record<string, unknown> | unknown[] | FormData | undefined

/** One field of a response (Proton wraps each answer: { Code, User }, { Code, Labels }...). */
async function take<T, K extends keyof T>(response: Promise<T>, key: K) {
  const data = await response
  return data[key]
}

export class ProtonClient {
  readonly baseUrl: string
  readonly appVersion: string
  private auth: ProtonAuth | null
  private refreshing: Promise<void> | null = null
  private readonly doFetch: typeof fetch

  constructor(
    auth: ProtonAuth | null,
    private readonly options: ClientOptions = {}
  ) {
    this.auth = auth
    this.baseUrl = (options.baseUrl ?? DEFAULT_API_URL).replace(/\/$/, '')
    this.appVersion = (options.appVersion || APP_VERSION).toLowerCase()
    this.doFetch = options.fetch ?? fetch
  }

  get session() {
    return this.auth
  }

  /* ------------------------------ Requests ------------------------------- */

  private async send(
    method: string,
    path: string,
    body?: Body,
    extraHeaders: Record<string, string> = {}
  ) {
    const headers: Record<string, string> = {
      'x-pm-appversion': this.appVersion,
      'Accept': 'application/vnd.protonmail.v1+json',
      ...extraHeaders,
    }
    if (this.auth) {
      headers['x-pm-uid'] = this.auth.UID
      headers.Authorization = `Bearer ${this.auth.AccessToken}`
    }
    let payload: RequestInit['body']
    if (body instanceof FormData) payload = body
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      payload = JSON.stringify(body)
    }
    return this.doFetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: payload,
      signal: AbortSignal.timeout(60_000),
    })
  }

  private async fail(response: Response): Promise<never> {
    let data: { Code?: number; Error?: string; Details?: unknown } = {}
    try {
      data = (await response.json()) as typeof data
    } catch {}
    throw new ProtonApiError(
      response.status,
      data.Code ?? 0,
      data.Error ?? `Proton answered ${response.status}`,
      data.Details
    )
  }

  /** A request with the session; one refresh and retry on 401. */
  async raw(method: string, path: string, body?: Body, headers?: Record<string, string>) {
    let response = await this.send(method, path, body, headers)
    if (response.status === 401 && this.auth) {
      await this.refresh()
      response = await this.send(method, path, body, headers)
    }
    if (!response.ok) await this.fail(response)
    return response
  }

  async json<T>(method: string, path: string, body?: Body, headers?: Record<string, string>) {
    const response = await this.raw(method, path, body, headers)
    const data = (await response.json()) as T & { Code?: number; Error?: string }
    if (data.Code !== undefined && data.Code !== 1000 && data.Code !== 1001) {
      throw new ProtonApiError(
        response.status,
        data.Code,
        data.Error ?? 'Proton refused the request'
      )
    }
    return data
  }

  /** New tokens from the refresh token; only one refresh at a time. */
  async refresh() {
    this.refreshing ??= (async () => {
      const auth = this.auth
      if (!auth) throw new ProtonSignedOut()
      const response = await this.send('POST', '/auth/v4/refresh', {
        UID: auth.UID,
        RefreshToken: auth.RefreshToken,
        ResponseType: 'token',
        GrantType: 'refresh_token',
        RedirectURI: 'https://protonmail.ch',
        State: crypto.randomUUID(),
      })
      if ([400, 422].includes(response.status)) {
        this.auth = null
        throw new ProtonSignedOut()
      }
      if (!response.ok) await this.fail(response)
      const next = (await response.json()) as ProtonAuth
      this.auth = { UID: auth.UID, AccessToken: next.AccessToken, RefreshToken: next.RefreshToken }
      await this.options.onAuth?.(this.auth)
    })().finally(() => (this.refreshing = null))
    return this.refreshing
  }

  /* -------------------------------- Login -------------------------------- */

  /** SRP login; the session is this client's from then on. */
  async login(username: string, password: string, verification?: HumanVerification) {
    const headers: Record<string, string> = verification
      ? {
          'x-pm-human-verification-token': verification.token,
          'x-pm-human-verification-token-type': verification.type,
        }
      : {}
    const info = await this.json<{
      Version: number
      Modulus: string
      ServerEphemeral: string
      Salt: string
      SRPSession: string
    }>('POST', '/auth/v4/info', { Username: username }, headers)
    const proofs = await proofsForLogin({ ...info, username, password })
    const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
    const auth = await this.json<AuthResponse>(
      'POST',
      '/auth/v4',
      {
        Username: username,
        ClientEphemeral: b64(proofs.clientEphemeral),
        ClientProof: b64(proofs.clientProof),
        SRPSession: info.SRPSession,
      },
      headers
    )
    if (auth.ServerProof !== b64(proofs.expectedServerProof)) {
      throw new Error('Proton’s server proof did not match. The connection may not be to Proton.')
    }
    this.auth = { UID: auth.UID, AccessToken: auth.AccessToken, RefreshToken: auth.RefreshToken }
    await this.options.onAuth?.(this.auth)
    return auth
  }

  async submitTotp(code: string) {
    await this.json('POST', '/auth/v4/2fa', { TwoFactorCode: code })
  }

  /** Ends the session at Proton. */
  async logout() {
    if (!this.auth) return
    try {
      await this.raw('DELETE', '/auth/v4')
    } finally {
      this.auth = null
    }
  }

  /* ------------------------------ Account -------------------------------- */

  async user() {
    return take(this.json<{ User: ProtonUser }>('GET', '/core/v4/users'), 'User')
  }

  async addresses() {
    return take(this.json<{ Addresses: ProtonAddress[] }>('GET', '/core/v4/addresses'), 'Addresses')
  }

  async salts() {
    return take(
      this.json<{ KeySalts: { ID: string; KeySalt: string | null }[] }>(
        'GET',
        '/core/v4/keys/salts'
      ),
      'KeySalts'
    )
  }

  /** A recipient's public keys; RecipientType 1 is a Proton address, 2 is outside. */
  async publicKeys(email: string) {
    return this.json<{ Keys: { Flags: number; PublicKey: string }[]; RecipientType: number }>(
      'GET',
      `/core/v4/keys?Email=${encodeURIComponent(email)}`
    )
  }

  /* ------------------------------- Labels -------------------------------- */

  async labels(type: number) {
    return take(
      this.json<{ Labels: ProtonLabel[] }>('GET', `/core/v4/labels?Type=${type}`),
      'Labels'
    )
  }

  async createLabel(req: { Name: string; Color: string; Type: number; ParentID?: string }) {
    return take(this.json<{ Label: ProtonLabel }>('POST', '/core/v4/labels', req), 'Label')
  }

  async updateLabel(id: string, req: { Name: string; Color: string; ParentID?: string }) {
    return take(this.json<{ Label: ProtonLabel }>('PUT', `/core/v4/labels/${id}`, req), 'Label')
  }

  async deleteLabel(id: string) {
    await this.json('DELETE', `/core/v4/labels/${id}`)
  }

  /* ------------------------------ Messages ------------------------------- */

  /** One page of message metadata, oldest first by ID (as the bridge syncs). */
  async messagePage(page: number, pageSize: number, filter: Record<string, unknown> = {}) {
    for (;;) {
      const res = await this.json<{ Messages: ProtonMessageMetadata[]; Stale?: Bool }>(
        'POST',
        '/mail/v4/messages',
        { ...filter, Page: page, PageSize: pageSize, Sort: 'ID', Desc: 0 },
        { 'X-HTTP-Method-Override': 'GET' }
      )
      if (!res.Stale) return res.Messages
    }
  }

  async message(id: string) {
    return take(this.json<{ Message: ProtonMessage }>('GET', `/mail/v4/messages/${id}`), 'Message')
  }

  /** An attachment's encrypted data packet (its key packets are on the message). */
  async attachment(id: string) {
    const response = await this.raw('GET', `/mail/v4/attachments/${id}`)
    return new Uint8Array(await response.arrayBuffer())
  }

  private async inPages(path: string, ids: string[], extra: Record<string, unknown> = {}) {
    for (let i = 0; i < ids.length; i += 150) {
      await this.json('PUT', path, { ...extra, IDs: ids.slice(i, i + 150) })
    }
  }

  markRead(ids: string[]) {
    return this.inPages('/mail/v4/messages/read', ids)
  }

  markUnread(ids: string[]) {
    return this.inPages('/mail/v4/messages/unread', ids)
  }

  label(ids: string[], labelId: string) {
    return this.inPages('/mail/v4/messages/label', ids, { LabelID: labelId })
  }

  unlabel(ids: string[], labelId: string) {
    return this.inPages('/mail/v4/messages/unlabel', ids, { LabelID: labelId })
  }

  /** Deletes for good (Proton only allows it from Trash, Spam and Drafts). */
  deleteMessages(ids: string[]) {
    return this.inPages('/mail/v4/messages/delete', ids)
  }

  /**
   * Adds messages as they are (IMAP APPEND): each an encrypted RFC822
   * literal, with the labels and flags it should have.
   */
  async importMessages(
    items: {
      encrypted: Uint8Array
      metadata: { AddressID: string; LabelIDs: string[]; Unread: Bool; Flags: number }
    }[]
  ) {
    const form = new FormData()
    const metadata: Record<string, unknown> = {}
    items.forEach((item, index) => {
      metadata[String(index)] = item.metadata
      form.append(
        String(index),
        new Blob([Buffer.concat([Buffer.from(item.encrypted), Buffer.from('\r\n')])], {
          type: 'message/rfc822',
        }),
        `${index}.eml`
      )
    })
    form.append('Metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }))
    const res = await this.json<{
      Responses: { Name: string; Response: { Code: number; Error?: string; MessageID?: string } }[]
    }>('POST', '/mail/v4/messages/import', form)
    return items.map((_, index) => {
      const entry = res.Responses.find((r) => r.Name === String(index))?.Response
      if (!entry || entry.Code !== 1000 || !entry.MessageID) {
        throw new ProtonApiError(
          200,
          entry?.Code ?? 0,
          entry?.Error ?? 'Proton did not import the message'
        )
      }
      return entry.MessageID
    })
  }

  /* ------------------------------- Sending ------------------------------- */

  async createDraft(req: Record<string, unknown>) {
    return take(this.json<{ Message: ProtonMessage }>('POST', '/mail/v4/messages', req), 'Message')
  }

  async uploadAttachment(fields: {
    MessageID: string
    Filename: string
    MIMEType: string
    Disposition: string
    ContentID?: string
    KeyPackets: Uint8Array
    DataPacket: Uint8Array
    Signature: Uint8Array
  }) {
    const form = new FormData()
    form.append('MessageID', fields.MessageID)
    form.append('Filename', fields.Filename)
    form.append('MIMEType', fields.MIMEType)
    form.append('Disposition', fields.Disposition)
    form.append('ContentID', fields.ContentID ?? '')
    for (const name of ['KeyPackets', 'DataPacket', 'Signature'] as const) {
      form.append(
        name,
        new Blob([Buffer.from(fields[name])], { type: 'application/octet-stream' }),
        'blob'
      )
    }
    return take(
      this.json<{ Attachment: ProtonAttachment }>('POST', '/mail/v4/attachments', form),
      'Attachment'
    )
  }

  async sendDraft(id: string, packages: unknown[]) {
    return take(
      this.json<{ Sent: ProtonMessage }>('POST', `/mail/v4/messages/${id}`, {
        Packages: packages,
      }),
      'Sent'
    )
  }

  /* ------------------------------- Events -------------------------------- */

  async latestEventId() {
    return take(this.json<{ EventID: string }>('GET', '/core/v4/events/latest'), 'EventID')
  }

  async event(id: string) {
    return this.json<ProtonEvent>('GET', `/core/v4/events/${id}`)
  }
}
