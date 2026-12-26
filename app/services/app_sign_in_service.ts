import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { DateTime } from 'luxon'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import AppSignIn from '#models/app_sign_in'
import type User from '#models/user'

/** Session key (in the sign-in sheet's session) for the app's challenge. */
const CHALLENGE_KEY = 'auth.app_challenge'

/** How long the WebView has to pick a result up. */
const TTL_SECONDS = 120

/** base64url SHA-256: 43 characters. */
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/

/** An app's challenge as sent, or null when there's none (or it's malformed). */
export function appChallenge(input: unknown) {
  return typeof input === 'string' && CHALLENGE_PATTERN.test(input) ? input : null
}

/** Session key for the desktop app's handback port (see handbackPort). */
const HANDBACK_KEY = 'auth.app_handback'

/**
 * The desktop app's handback port: it listens on 127.0.0.1 there for the
 * token, once (desktop/src/handback.ts, RFC 8252's loopback redirect). A
 * chatter:// link can't reach an app run from the repository on a Mac,
 * where only an installed app may claim a URL scheme. Null when none (iOS
 * uses its sign-in sheet; older desktop builds, the link).
 */
export function handbackPort(input: unknown) {
  const port = Number(input)
  return Number.isInteger(port) && port >= 1024 && port <= 65_535 ? port : null
}

/** Where the browser goes to hand a token back to the app. */
export function handbackPath(token: string, port: number | null | undefined) {
  return `/auth/app-callback?token=${token}${port ? `&port=${port}` : ''}`
}

export type AppSignInResult =
  | { outcome: 'sign_in'; user: User; suggestedName: string | null }
  | { outcome: 'check_email'; email: string }
  | { outcome: 'failed'; message: string }

const sha256 = (value: string) => createHash('sha256').update(value)

/**
 * Social sign-in from the iOS app.
 *
 * Google, Microsoft and Facebook refuse embedded WebViews, so the app runs
 * the OAuth flow in the system's sign-in sheet (ASWebAuthenticationSession).
 * That sheet has its own cookies, so signing in there would sign in the
 * sheet, not the app. Instead:
 *
 * 1. The WebView makes a random verifier and starts the flow at
 *    /auth/<provider>/app?challenge=<sha256(verifier)>.
 * 2. The callback parks the result here with a single-use token and sends
 *    the sheet to /auth/app-callback?token=…, which iOS hands to the app.
 * 3. The WebView posts the token and the verifier to /auth/app-handoff, which
 *    applies the result to the WebView's own session.
 *
 * The token alone is useless: without the verifier, which never left the
 * WebView, nobody else can redeem it (the same idea as OAuth PKCE).
 */
export default class AppSignInService {
  /** Remembers the app's challenge for this OAuth flow (none: a browser flow). */
  static begin(ctx: HttpContext) {
    const challenge = appChallenge(ctx.request.input('challenge'))
    const port = challenge ? handbackPort(ctx.request.input('handback')) : null
    if (challenge) {
      ctx.session.put(CHALLENGE_KEY, challenge)
    } else {
      ctx.session.forget(CHALLENGE_KEY)
    }
    if (port) ctx.session.put(HANDBACK_KEY, port)
    else ctx.session.forget(HANDBACK_KEY)
  }

  /** The app's challenge if this OAuth flow came from the app (once only). */
  static takeChallenge(ctx: HttpContext): string | null {
    return ctx.session.pull(CHALLENGE_KEY) ?? null
  }

  /** The desktop app's handback port for this flow, if it gave one (once only). */
  static takeHandback(ctx: HttpContext): number | null {
    return handbackPort(ctx.session.pull(HANDBACK_KEY))
  }

  /** Parks `result` for the app and returns the URL that hands it over. */
  static async park(challenge: string, result: AppSignInResult, port: number | null = null) {
    // Clear out results nobody picked up (formatted like the stored timestamps).
    const format = db.connection().dialect.dateTimeFormat
    await AppSignIn.query().where('expires_at', '<', DateTime.now().toFormat(format)).delete()

    const token = randomBytes(32).toString('base64url')
    await AppSignIn.create({
      tokenHash: sha256(token).digest('hex'),
      challenge,
      outcome: result.outcome,
      userId: result.outcome === 'sign_in' ? result.user.id : null,
      suggestedName: result.outcome === 'sign_in' ? result.suggestedName : null,
      email: result.outcome === 'check_email' ? result.email : null,
      message: result.outcome === 'failed' ? result.message.slice(0, 255) : null,
      expiresAt: DateTime.now().plus({ seconds: TTL_SECONDS }),
    })
    return handbackPath(token, port)
  }

  /**
   * Redeems a parked result: deleted on first use, whatever the verifier.
   * Null when the token is unknown or expired, or the verifier is wrong.
   */
  static async redeem(token: unknown, verifier: unknown) {
    if (typeof token !== 'string' || typeof verifier !== 'string' || token.length > 100) {
      return null
    }
    const record = await AppSignIn.findBy('tokenHash', sha256(token).digest('hex'))
    if (!record) return null
    await record.delete()

    const expected = Buffer.from(record.challenge)
    const actual = Buffer.from(sha256(verifier).digest('base64url'))
    const matches = expected.length === actual.length && timingSafeEqual(expected, actual)
    if (!matches || record.expiresAt < DateTime.now()) return null
    return record
  }
}
