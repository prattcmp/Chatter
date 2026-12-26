import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { DateTime } from 'luxon'
import config from '@adonisjs/core/services/config'
import encryption from '@adonisjs/core/services/encryption'
import env from '#start/env'
import MailAccount, { type OAuthProvider } from '#models/mail/mail_account'
import LocalMailMode from '#services/local_mail_mode'

type ProviderInfo = {
  label: string
  authorizeUrl: string
  tokenUrl: string
  scopes: string[]
  extraParams: Record<string, string>
  /** Where to ask for the address when the ID token leaves it out. */
  userInfoUrl?: string
  imap: { host: string; port: number; secure: boolean }
  smtp: { host: string; port: number; secure: boolean }
}

/**
 * Gmail, Microsoft 365 and Yahoo, by OAuth: their IMAP and SMTP servers take an
 * access token (XOAUTH2) in place of a password, so there's no app password
 * to make, and work accounts whose organization turned passwords off work.
 *
 * Yahoo gives mail access only to apps it has approved, so there it's used
 * when this server has such an app; without one, a Yahoo account signs in
 * to the same servers with an app password (yahoo_mail_service.ts).
 */
export const OAUTH_PROVIDERS: Record<OAuthProvider, ProviderInfo> = {
  google: {
    label: 'Gmail',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scopes: ['openid', 'email', 'profile', 'https://mail.google.com/'],
    // A refresh token every time, so reconnecting works.
    extraParams: { access_type: 'offline', prompt: 'consent' },
    imap: { host: 'imap.gmail.com', port: 993, secure: true },
    smtp: { host: 'smtp.gmail.com', port: 465, secure: true },
  },
  microsoft: {
    label: 'Microsoft 365',
    authorizeUrl: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token',
    scopes: [
      'openid',
      'email',
      'profile',
      'offline_access',
      'https://outlook.office.com/IMAP.AccessAsUser.All',
      'https://outlook.office.com/SMTP.Send',
    ],
    extraParams: { prompt: 'select_account' },
    imap: { host: 'outlook.office365.com', port: 993, secure: true },
    // STARTTLS on 587: Microsoft's only submission port.
    smtp: { host: 'smtp.office365.com', port: 587, secure: false },
  },
  yahoo: {
    label: 'Yahoo Mail',
    authorizeUrl: 'https://api.login.yahoo.com/oauth2/request_auth',
    tokenUrl: 'https://api.login.yahoo.com/oauth2/get_token',
    // mail-w: reading, changing and sending.
    scopes: ['openid', 'email', 'profile', 'mail-w'],
    extraParams: {},
    userInfoUrl: 'https://api.login.yahoo.com/openid/v1/userinfo',
    imap: { host: 'imap.mail.yahoo.com', port: 993, secure: true },
    smtp: { host: 'smtp.mail.yahoo.com', port: 465, secure: true },
  },
}

const TICKET_PURPOSE = 'mail-oauth-ticket'
const STATE_PURPOSE = 'mail-oauth-state'
export const NONCE_COOKIE = 'mail_oauth_nonce'

/**
 * `c`: the app's challenge (sha256 of a verifier only that app holds), when
 * the iOS or desktop app started it. Its result is then handed back to that
 * app instead of being saved where the browser ends up (see park and claim).
 */
/** `h`: the desktop app's handback port on 127.0.0.1, when it gave one (handbackPort). */
type Ticket = { u: number; p: OAuthProvider; id: string; c?: string; h?: number }
type State = {
  u: number
  p: OAuthProvider
  n: string
  v: string
  w: boolean
  c?: string
  h?: number
}

/** What signing in at the provider gave: the address and the tokens for it. */
type Connected = {
  provider: OAuthProvider
  email: string
  name: string | null
  refreshToken: string
  accessToken: string
  expiresIn: number
}

/** How long the app has to pick a result up. */
const PARKED_FOR_MS = 5 * 60_000

/** Results waiting for the app that started them, by the hash of their one-time token. */
const parked = new Map<string, { u: number; c: string; connected: Connected; at: number }>()

const sha256 = (value: string) => createHash('sha256').update(value).digest()

export class MailAuthExpired extends Error {
  constructor(provider: OAuthProvider) {
    super(
      `${OAUTH_PROVIDERS[provider].label} signed Chatter out. Connect the account again in Settings → Email.`
    )
    this.name = 'MailAuthExpired'
  }
}

const b64url = (bytes: Buffer) => bytes.toString('base64url')

/** Tickets used already (each starts one flow), until they'd have expired anyway. */
const usedTickets = new Map<string, number>()

export default class MailOAuthService {
  static credentials(provider: OAuthProvider) {
    return config.get<{ clientId: string; clientSecret: string; tenant?: string }>(
      `email.oauth.${provider}`
    )
  }

  /**
   * The providers this server can connect: an id and secret configured. The
   * desktop app's local engine signs in as a public app (PKCE, which every
   * flow here uses, in place of a secret), so there an id is enough.
   */
  static enabled(): OAuthProvider[] {
    return (Object.keys(OAUTH_PROVIDERS) as OAuthProvider[]).filter((p) => {
      const { clientId, clientSecret } = this.credentials(p)
      return Boolean(clientId && (clientSecret || LocalMailMode.enabled))
    })
  }

  static isProvider(value: unknown): value is OAuthProvider {
    return typeof value === 'string' && Object.hasOwn(OAUTH_PROVIDERS, value)
  }

  private static url(template: string, provider: OAuthProvider) {
    return template.replace('{tenant}', this.credentials(provider).tenant ?? 'common')
  }

  static redirectUri(provider: OAuthProvider) {
    return `${env.get('APP_URL')}/mail/oauth/${provider}/callback`
  }

  /* --------------------------------- Flow --------------------------------- */

  /**
   * A single-use ticket that starts a connection for this user, from any
   * browser (the website, the iOS sign-in sheet, the desktop's browser).
   */
  static ticket(
    userId: number,
    provider: OAuthProvider,
    challenge: string | null = null,
    handback: number | null = null
  ) {
    const ticket: Ticket = { u: userId, p: provider, id: b64url(randomBytes(12)) }
    if (challenge) ticket.c = challenge
    if (challenge && handback) ticket.h = handback
    return encryption.encrypt(ticket, '10 minutes', TICKET_PURPOSE)
  }

  static readTicket(token: string, provider: OAuthProvider) {
    const ticket = encryption.decrypt<Ticket>(token, TICKET_PURPOSE)
    if (!ticket || ticket.p !== provider) return null
    const now = Date.now()
    for (const [id, at] of usedTickets) if (now - at > 15 * 60_000) usedTickets.delete(id)
    if (usedTickets.has(ticket.id)) return null
    return ticket
  }

  /**
   * Where to send the browser at the provider, and the nonce to set as a
   * cookie there: the callback only counts in the browser that started it.
   */
  static authorization(ticket: Ticket, sameSession: boolean) {
    usedTickets.set(ticket.id, Date.now())
    const provider = OAUTH_PROVIDERS[ticket.p]
    const nonce = b64url(randomBytes(16))
    const verifier = b64url(randomBytes(32))
    const state: State = { u: ticket.u, p: ticket.p, n: nonce, v: verifier, w: sameSession }
    if (ticket.c) state.c = ticket.c
    if (ticket.h) state.h = ticket.h
    const params = new URLSearchParams({
      client_id: this.credentials(ticket.p).clientId,
      redirect_uri: this.redirectUri(ticket.p),
      response_type: 'code',
      scope: provider.scopes.join(' '),
      state: encryption.encrypt(state, '15 minutes', STATE_PURPOSE),
      code_challenge: b64url(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
      // Yahoo's OpenID Connect asks for one. The state and its cookie are what's checked.
      ...(ticket.p === 'yahoo' ? { nonce: b64url(randomBytes(16)) } : {}),
      ...provider.extraParams,
    })
    return { url: `${this.url(provider.authorizeUrl, ticket.p)}?${params}`, nonce }
  }

  static readState(value: string, provider: OAuthProvider, nonce: string | undefined) {
    const state = encryption.decrypt<State>(value, STATE_PURPOSE)
    if (!state || state.p !== provider || !nonce || state.n !== nonce) return null
    return state
  }

  private static async token(provider: OAuthProvider, body: Record<string, string>) {
    const { clientId, clientSecret } = this.credentials(provider)
    const response = await fetch(this.url(OAUTH_PROVIDERS[provider].tokenUrl, provider), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept': 'application/json',
      },
      // A public app (the local engine) has no secret to send.
      body: new URLSearchParams({
        client_id: clientId,
        ...(clientSecret ? { client_secret: clientSecret } : {}),
        ...body,
      }),
      signal: AbortSignal.timeout(20_000),
    })
    const data = (await response.json().catch(() => ({}))) as {
      access_token?: string
      refresh_token?: string
      expires_in?: number
      id_token?: string
      error?: string
      error_description?: string
    }
    if (!response.ok || !data.access_token) {
      const error = new Error(
        data.error_description || data.error || `Token request failed (${response.status})`
      )
      ;(error as Error & { code?: string }).code = data.error
      throw error
    }
    return data
  }

  /**
   * The callback's code, exchanged for tokens, and the account it's for.
   * The ID token comes straight from the provider over TLS, so its claims
   * are read without checking its signature.
   */
  static async connect(state: State, code: string) {
    return this.save(state.u, await this.exchange(state, code))
  }

  /** The callback's code, exchanged for the address and its tokens. */
  static async exchange(state: State, code: string): Promise<Connected> {
    const tokens = await this.token(state.p, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.redirectUri(state.p),
      code_verifier: state.v,
    })
    const claims = tokens.id_token
      ? (JSON.parse(
          Buffer.from(tokens.id_token.split('.')[1] ?? '', 'base64url').toString('utf8')
        ) as {
          email?: string
          email_verified?: boolean
          preferred_username?: string
          name?: string
        })
      : {}
    const address =
      claims.email ??
      claims.preferred_username ??
      (await this.addressFromUserInfo(state.p, tokens.access_token!))
    const email = (address ?? '').trim().toLowerCase()
    if (!email.includes('@')) throw new Error('The provider didn’t say which address this is.')
    if (!tokens.refresh_token)
      throw new Error('The provider didn’t allow offline access. Try connecting again.')
    return {
      provider: state.p,
      email,
      name: claims.name ?? null,
      refreshToken: tokens.refresh_token,
      accessToken: tokens.access_token!,
      expiresIn: tokens.expires_in ?? 3000,
    }
  }

  /** The provider's own answer to whose access token this is. */
  private static async addressFromUserInfo(provider: OAuthProvider, accessToken: string) {
    const url = OAUTH_PROVIDERS[provider].userInfoUrl
    if (!url) return null
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    })
    const data = (await response.json().catch(() => ({}))) as { email?: string }
    return response.ok ? (data.email ?? null) : null
  }

  /** Makes (or brings up to date) the mail account for what signing in gave. */
  static save(userId: number, connected: Connected) {
    return this.keep(userId, connected.provider, connected.email, connected.name, {
      imapPassword: null,
      smtpPassword: null,
      oauthRefreshToken: connected.refreshToken,
      oauthAccessToken: connected.accessToken,
      oauthExpiresAt: DateTime.now().plus({ seconds: connected.expiresIn }),
    })
  }

  /**
   * The account someone already has for an address at a provider. For Yahoo,
   * also one added by hand with Yahoo's servers: it's the same mailbox, so
   * it becomes a Yahoo account instead of syncing a second time.
   */
  private static existing(userId: number, provider: OAuthProvider, email: string) {
    return MailAccount.query()
      .where('userId', userId)
      .where('emailAddress', email)
      .where((query) => {
        query.where('provider', provider)
        if (provider !== 'yahoo') return
        query.orWhere((byHand) => {
          byHand.where('provider', 'imap').where('imapHost', OAUTH_PROVIDERS.yahoo.imap.host)
        })
      })
      .orderBy('provider', 'desc')
      .first()
  }

  /** The mail account for an address at a provider, made or updated with how it signs in now. */
  static async keep(
    userId: number,
    provider: OAuthProvider,
    email: string,
    name: string | null,
    signIn: Pick<
      MailAccount,
      'imapPassword' | 'smtpPassword' | 'oauthRefreshToken' | 'oauthAccessToken' | 'oauthExpiresAt'
    >
  ) {
    const info = OAUTH_PROVIDERS[provider]
    const account = (await this.existing(userId, provider, email)) ?? new MailAccount()
    const isNew = !account.$isPersisted
    account.merge({
      userId,
      provider,
      emailAddress: email,
      displayName: account.displayName ?? name,
      // Shown in Settings; connections use OAUTH_PROVIDERS.
      imapHost: info.imap.host,
      imapPort: info.imap.port,
      imapSecure: info.imap.secure,
      imapUsername: email,
      smtpHost: info.smtp.host,
      smtpPort: info.smtp.port,
      smtpSecure: info.smtp.secure,
      smtpUsername: email,
      ...signIn,
      lastSyncError: null,
    })
    if (isNew) {
      const others = await MailAccount.query().where('userId', userId).first()
      account.isDefault = !others
    }
    await account.save()
    return account
  }

  /* --------------------- Handing a result back to an app -------------------- */

  /**
   * From the iOS or desktop app, the browser that signs in isn't signed in
   * to Chatter, so the result can't simply be saved there: a ticket link
   * someone else sent you would put your mailbox in their account. Instead
   * it waits here, briefly, under a one-time token the browser hands back
   * to the app (through /auth/app-callback, like social sign-in), and only
   * the app holding the verifier behind the ticket's challenge can claim it.
   * A link from someone else ends on your own computer, where their app
   * isn't, so they never get the token.
   */
  static park(state: State, connected: Connected) {
    const now = Date.now()
    for (const [key, entry] of parked) if (now - entry.at > PARKED_FOR_MS) parked.delete(key)
    const token = b64url(randomBytes(32))
    parked.set(sha256(token).toString('hex'), { u: state.u, c: state.c!, connected, at: now })
    return token
  }

  /**
   * The app's claim: its token and verifier, under the session of the
   * account that started it. Once only. The account, or null.
   */
  static async claim(userId: number, token: string, verifier: string) {
    const key = sha256(token).toString('hex')
    const entry = parked.get(key)
    parked.delete(key)
    if (!entry || Date.now() - entry.at > PARKED_FOR_MS || entry.u !== userId) return null
    const given = sha256(verifier)
    const expected = Buffer.from(entry.c, 'base64url')
    if (expected.length !== given.length || !timingSafeEqual(given, expected)) return null
    return this.save(userId, entry.connected)
  }

  /** An access token for IMAP/SMTP, refreshed when it's about to expire. */
  static async accessToken(account: MailAccount) {
    const provider = account.provider as OAuthProvider
    if (
      account.oauthAccessToken &&
      account.oauthExpiresAt &&
      account.oauthExpiresAt > DateTime.now().plus({ seconds: 90 })
    ) {
      return account.oauthAccessToken
    }
    if (!account.oauthRefreshToken) throw new MailAuthExpired(provider)
    let tokens: Awaited<ReturnType<typeof MailOAuthService.token>>
    try {
      tokens = await this.token(provider, {
        grant_type: 'refresh_token',
        refresh_token: account.oauthRefreshToken,
        // Yahoo's refresh takes the redirect address instead of scopes.
        ...(provider === 'yahoo'
          ? { redirect_uri: this.redirectUri(provider) }
          : { scope: OAUTH_PROVIDERS[provider].scopes.join(' ') }),
      })
    } catch (error) {
      if ((error as { code?: string }).code === 'invalid_grant') {
        account.oauthAccessToken = null
        account.oauthRefreshToken = null
        account.lastSyncError = new MailAuthExpired(provider).message
        await account.save()
        throw new MailAuthExpired(provider)
      }
      throw error
    }
    account.oauthAccessToken = tokens.access_token!
    // Microsoft hands out a new refresh token each time; Google keeps the old one.
    if (tokens.refresh_token) account.oauthRefreshToken = tokens.refresh_token
    account.oauthExpiresAt = DateTime.now().plus({ seconds: tokens.expires_in ?? 3000 })
    await account.save()
    return account.oauthAccessToken
  }
}
