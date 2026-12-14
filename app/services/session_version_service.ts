import type { HttpContext } from '@adonisjs/core/http'
import AuthToken from '#models/auth_token'
import User from '#models/user'
import KnownPhone from '#services/known_phone'
import PushService from '#services/push_service'
import { mayRememberDevice } from '#services/native_app'
import { CHALLENGE_KEYS } from '#services/password_auth_service'

/** Session key holding the user's session version at login. */
const VERSION_KEY = 'auth.session_version'

/** Session key: when the user last proved it's them (login or re-confirmation). */
const CONFIRMED_AT_KEY = 'auth.confirmed_at'

/** Session key: where to return after confirming or signing in. */
export const INTENDED_KEY = 'auth.intended'

/** How long a confirmation unlocks security changes. */
const CONFIRMATION_MINUTES = 10

/** Session keys that belong to a sign-in and are cleared with it. */
export const SIGN_IN_KEYS = [
  'auth.email',
  'auth.suggested_name',
  'auth.pending',
  VERSION_KEY,
  CONFIRMED_AT_KEY,
  INTENDED_KEY,
  ...CHALLENGE_KEYS,
]

/**
 * Signs out other sessions when the password or 2FA changes.
 *
 * Each session stores `users.session_version` at login. Bumping the column
 * makes every other session stale; the global check in SilentAuthMiddleware
 * then logs them out on their next request. The current session is updated
 * right away, so it stays signed in.
 */
export default class SessionVersionService {
  /**
   * Logs `user` in and records the session version. Use for every login.
   * The iOS app also gets a "stay signed in" token, so a phone isn't signed
   * out whenever the 2-hour session lapses; browsers never do, even ones
   * that claim to be the app (see mayRememberDevice).
   */
  static async login(ctx: HttpContext, user: User) {
    await ctx.auth.use('web').login(user, mayRememberDevice(ctx.request))
    ctx.session.put(VERSION_KEY, user.sessionVersion ?? 0)
    // Signing in counts as proving it's you, so security changes right after are allowed.
    this.markConfirmed(ctx)
    KnownPhone.remember(ctx, user.phone)
    if (user.pushTakenAt) {
      // Another account signed in on one of their phones, which took its notifications.
      ctx.session.flash(
        'success',
        'Notifications stopped on a phone where another account signed in. Sign in there again to turn them back on.'
      )
      user.pushTakenAt = null
      await user.save()
    }
  }

  /** Records that the user just proved it's them (password, code or email link). */
  static markConfirmed(ctx: HttpContext) {
    ctx.session.put(CONFIRMED_AT_KEY, Date.now())
  }

  /**
   * Whether the user proved it's them within the last few minutes. Required
   * for security changes, so a borrowed or stolen session alone can't make
   * them. A session with no record (e.g. created another way) isn't confirmed.
   */
  static isRecentlyConfirmed(ctx: HttpContext) {
    const at = Number(ctx.session.get(CONFIRMED_AT_KEY) ?? 0)
    return Date.now() - at < CONFIRMATION_MINUTES * 60_000
  }

  /**
   * Signs out every other session of `user`, keeping the current one. Also
   * cancels any sign-in links still waiting in their inbox, so a link sent
   * before a password or 2FA change can't be used to get back in after it.
   */
  static async bump(ctx: HttpContext, user: User) {
    user.sessionVersion = (user.sessionVersion ?? 0) + 1
    await user.save()
    // Sign-in links only ever go to an email (phone-only accounts have none).
    if (user.email) await AuthToken.query().where('email', user.email).delete()
    // "Stay signed in" tokens would bring signed-out sessions back, so all go.
    for (const token of await User.rememberMeTokens.all(user)) {
      await User.rememberMeTokens.delete(user, token.identifier)
    }
    // Other devices stop getting notifications too.
    await PushService.revokeOthers(ctx, user)
    ctx.session.put(VERSION_KEY, user.sessionVersion)
    // This device keeps its own: the app gets a fresh token.
    if (mayRememberDevice(ctx.request)) await ctx.auth.use('web').login(user, true)
  }

  /**
   * A session brought back by a "stay signed in" token starts empty. Its
   * token survived every version bump (bump deletes them all), so it is
   * current: record that, or the version check would sign it straight out.
   */
  static restoredFromRememberToken(ctx: HttpContext, user: User) {
    ctx.session.put(VERSION_KEY, user.sessionVersion ?? 0)
  }

  /**
   * Whether this session is still current. A session without a stored
   * version counts as version 0 (e.g. created before this feature).
   */
  static isCurrent(ctx: HttpContext, user: User) {
    return Number(ctx.session.get(VERSION_KEY) ?? 0) === Number(user.sessionVersion ?? 0)
  }

  /** Logs out and forgets everything the sign-in left in the session. */
  static async logout(ctx: HttpContext) {
    // This device stops getting notifications for the account it left.
    await PushService.unregisterCurrent(ctx)
    await ctx.auth.use('web').logout()
    for (const key of SIGN_IN_KEYS) {
      ctx.session.forget(key)
    }
  }
}
