import { createHash, randomBytes } from 'node:crypto'
import { DateTime } from 'luxon'
import env from '#start/env'
import config from '@adonisjs/core/services/config'
import logger from '@adonisjs/core/services/logger'
import mail from '@adonisjs/mail/services/main'
import db from '@adonisjs/lucid/services/db'
import string from '@adonisjs/core/helpers/string'
import { urlFor } from '@adonisjs/core/services/url_builder'
import limiter from '@adonisjs/limiter/services/main'
import AuthToken, { type AuthTokenPurpose } from '#models/auth_token'
import MagicLinkNotification from '#mails/magic_link_notification'
import User from '#models/user'
import DefaultUserService from '#services/default_user_service'
import { allowed } from '#services/limits'
import type { SocialProvider } from '#config/chatter'
import type { HttpContext } from '@adonisjs/core/http'

/** Session key for the emails this browser asked for a link for. */
const REQUESTED_KEY = 'magic_link.requested'
/** How many requested emails one session remembers. */
const REQUESTED_LIMIT = 5

/**
 * A social identity to link once the email owner clicks the link. Used for
 * providers that don't verify emails (see SocialAuthService).
 */
export type PendingSocialLink = {
  provider: SocialProvider
  providerUserId: string
  suggestedName: string | null
}

export type SendOptions = {
  socialLink?: PendingSocialLink
  /** Same-site path to return to once the link is used (see INTENDED_KEY). */
  redirectTo?: string | null
  /**
   * Asked for from the desktop app: its challenge (see AppSignInService), so
   * using the link in the browser also signs the app in.
   */
  appChallenge?: string | null
  /** The desktop app's handback port, if chatter:// links can't reach it (see handbackPort). */
  appHandback?: number | null
}

/**
 * Issues and redeems single-use magic links (signup confirmation and
 * passwordless login). Only a SHA-256 hash of each token is stored, and a
 * token is deleted as soon as it's used.
 */
export default class MagicLinkService {
  // Tokens are random and high-entropy, so a plain SHA-256 is enough (no salt needed).
  static hash(token: string) {
    return createHash('sha256').update(token).digest('hex')
  }

  /**
   * Sends whichever link fits `email`: a login link for an existing account,
   * a signup link for a new one. Callers respond the same way either way, so
   * the response never reveals whether an account exists.
   *
   * The default account (used only when auth is disabled) never gets a link.
   * Returns whether a link was sent (false inside the cooldown).
   */
  static async sendFor(email: string, options: SendOptions = {}) {
    if (email === DefaultUserService.email()) return false

    const user = await User.findBy('email', email)
    return this.send(email, user ? 'login' : 'signup', user ?? undefined, options)
  }

  /**
   * One link per email address per cooldown window (`chatter.auth.magicLinkCooldown`).
   * Keyed by email only, so changing IP or page doesn't get around it.
   * Adding an email (from Settings) has its own, so its countdown doesn't
   * tell whether someone is signing in with that email.
   */
  private static cooldown() {
    return limiter.use({
      requests: 1,
      duration: config.get<string>('chatter.auth.magicLinkCooldown'),
    })
  }

  private static cooldownKey(email: string, purpose?: AuthTokenPurpose) {
    const kind = purpose === 'add_email' ? 'add_link_email' : 'magic_link_email'
    return `${kind}:${email.trim().toLowerCase()}`
  }

  /**
   * Starts `email`'s cooldown. False inside one: nothing may be sent, and the
   * previous link stays valid. Callers respond the same either way, so this
   * reveals nothing about whether an account exists.
   */
  static async startCooldown(email: string, purpose: AuthTokenPurpose) {
    if (await allowed(this.cooldown(), this.cooldownKey(email, purpose))) return true
    logger.info({ email, purpose }, 'Magic link not sent: requested again too soon')
    return false
  }

  /** Seconds until another link can be sent to `email` (0 when it can now). */
  static resendAvailableIn(email: string, purpose?: AuthTokenPurpose) {
    return this.cooldown().availableIn(this.cooldownKey(email, purpose))
  }

  /** Lifts the cooldown for `email`, e.g. in tests that send twice in a row. */
  static clearCooldown(email: string, purpose?: AuthTokenPurpose) {
    return this.cooldown().delete(this.cooldownKey(email, purpose))
  }

  static async send(
    email: string,
    purpose: AuthTokenPurpose,
    user?: User,
    options: SendOptions = {}
  ): Promise<boolean> {
    if (!(await this.startCooldown(email, purpose))) return false
    await this.issue(email, purpose, user, options)
    return true
  }

  /** Makes a link and sends it, whatever the cooldown: callers start that first. */
  static async issue(
    email: string,
    purpose: AuthTokenPurpose,
    user?: User,
    { socialLink, redirectTo, appChallenge, appHandback }: SendOptions = {}
  ) {
    const ttl = config.get<string>('chatter.auth.magicLinkTtl')
    const token = randomBytes(32).toString('base64url')

    // Only the newest link for an email + purpose works; also clear out expired links.
    await AuthToken.query().where({ email, purpose }).delete()
    await this.pruneExpired()

    await AuthToken.create({
      email,
      purpose,
      userId: user?.id ?? null,
      tokenHash: this.hash(token),
      expiresAt: DateTime.now().plus({ milliseconds: string.milliseconds.parse(ttl) }),
      provider: socialLink?.provider ?? null,
      providerUserId: socialLink?.providerUserId ?? null,
      suggestedName: socialLink?.suggestedName ?? null,
      redirectTo: this.safeRedirect(redirectTo),
      appChallenge: appChallenge ?? null,
      appHandback: appChallenge ? (appHandback ?? null) : null,
    })

    // Emails need an absolute URL, so prefix with APP_URL. An add-email link
    // has its own page: it adds the email to the signed-in account, and
    // never signs anyone in (see SignInEmailService).
    const route = purpose === 'add_email' ? 'sign_in_email.show_confirm' : 'magic_link.show'
    const url = urlFor(route, { token }, { prefixUrl: env.get('APP_URL') })

    // Local development without a mail server: print the link instead.
    // In production a missing SMTP config fails loudly in mail.send.
    if (config.get<boolean>('chatter.auth.logMagicLinks')) {
      logger.info({ email, purpose }, `Magic link (SMTP_HOST not set, not emailed): ${url}`)
      return
    }

    await mail.send(new MagicLinkNotification(email, url, purpose, ttl))
    // The URL carries a sign-in token, so it is never logged once emailed.
    logger.info({ email, purpose }, 'Magic link emailed')
  }

  /**
   * Notes that this browser asked for a link for `email`, so the link's page
   * can sign in straight away when it opens here (see `requestedHere`).
   * Stored in the server-side session, so another site can't set it.
   */
  static rememberRequest(session: HttpContext['session'], email: string) {
    const normalized = email.trim().toLowerCase()
    const earlier: unknown = session.get(REQUESTED_KEY)
    const list = (Array.isArray(earlier) ? earlier : []).filter(
      (entry): entry is string => typeof entry === 'string' && entry !== normalized
    )
    session.put(REQUESTED_KEY, [...list, normalized].slice(-REQUESTED_LIMIT))
  }

  /**
   * Whether this browser asked for a link for `email`. A link opened anywhere
   * else (for example, one that someone else asked for with their own email
   * and sent on) needs a click before it signs in, so it can't silently swap
   * the account this browser is signed in to.
   */
  static requestedHere(session: HttpContext['session'], email: string) {
    const list: unknown = session.get(REQUESTED_KEY)
    return Array.isArray(list) && list.includes(email.trim().toLowerCase())
  }

  /**
   * Keeps only same-site paths that fit the column, so a stored value can
   * never send anyone to another site.
   */
  static safeRedirect(path: string | null | undefined) {
    if (!path || !path.startsWith('/') || path.startsWith('//') || path.length > 2048) {
      return null
    }
    return path
  }

  /**
   * Looks a token up without using it (for the "Continue" page), or null
   * when it's unknown or expired.
   */
  static async find(token: string) {
    const record = await AuthToken.findBy('token_hash', this.hash(token))

    // Expiration is checked here, not in SQL, so it doesn't depend on how the
    // database stores timestamps.
    if (!record || record.expiresAt < DateTime.now()) {
      return null
    }
    return record
  }

  /**
   * Redeems a token: returns its record and deletes it, so it can never be
   * used again. Null when the token is unknown or expired.
   */
  static async consume(token: string) {
    const record = await this.find(token)
    if (!record) return null

    /**
     * Two requests with the same link can both get past `find` before either
     * deletes it. Only the one whose delete removes the row goes on, so a link
     * starts one session at most (as PasswordAuthService.take does).
     */
    const deleted = await AuthToken.query()
      .where('id', record.id)
      .where('token_hash', record.tokenHash)
      .delete()
    if ((Number(Array.isArray(deleted) ? deleted[0] : deleted) || 0) !== 1) return null
    // With the link used there is no live one left, so allow a new one right
    // away. Only the inbox owner can get here, so this doesn't help spammers.
    await this.clearCooldown(record.email, record.purpose)
    return record
  }

  /**
   * Deletes expired tokens. Runs on every send, and on demand with
   * `node ace auth:prune-tokens`. Returns how many were removed.
   *
   * `now` is formatted the way the database stores timestamps (plain strings
   * on SQLite), so the comparison is correct on every database.
   */
  static async pruneExpired() {
    const format = db.connection().dialect.dateTimeFormat
    const deleted = await AuthToken.query()
      .where('expires_at', '<', DateTime.now().toFormat(format))
      .delete()
    return Number(Array.isArray(deleted) ? deleted[0] : deleted) || 0
  }
}
