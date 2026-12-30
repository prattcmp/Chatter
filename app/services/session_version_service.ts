import type { HttpContext } from '@adonisjs/core/http'
import AuthToken from '#models/auth_token'
import type User from '#models/user'
import KnownPhone from '#services/known_phone'
import PushService from '#services/push_service'
import MailDeviceService from '#services/mail/mail_device_service'
import RememberedSignInService, {
  FAMILY_KEY,
  REPLACED_TOKEN_KEY,
} from '#services/remembered_sign_in_service'
import { mayRememberDevice } from '#services/native_app'
import { CHALLENGE_KEYS } from '#services/password_auth_service'

/** Session key holding the user's session version at login. */
const VERSION_KEY = 'auth.session_version'

/** Session key: when the user last proved it's them (login or re-confirmation). */
const CONFIRMED_AT_KEY = 'auth.confirmed_at'

/**
 * Session key: how they last proved it: 'sign-in' (signing in with a
 * password or a social account) or 'check' (the "confirm it's you" step:
 * a password, an authenticator or texted code, or an emailed link; or
 * signing in with an emailed link or texted code, which prove the same).
 * See isExplicitlyConfirmed.
 */
const CONFIRMED_BY_KEY = 'auth.confirmed_by'

/**
 * Session key: when this browser redeemed an emailed link or a texted
 * sign-in code. The sign-in it finishes (after a 2FA step, if any) counts
 * as a 'check': it's the same proof "confirm it's you" would ask for, so
 * someone who forgot their password isn't sent to their inbox twice.
 */
export const CONFIRM_LINK_KEY = 'auth.confirm_link'

/** Session key: where to return after confirming or signing in. */
export const INTENDED_KEY = 'auth.intended'

/**
 * Session key: the "Keep me signed in" choice made on /login, read when the
 * sign-in finishes (after a password, link, texted code or 2FA step).
 */
const REMEMBER_CHOICE_KEY = 'auth.remember'

/** Session key: whether this sign-in got a "stay signed in" token. */
const REMEMBERED_KEY = 'auth.remembered'

/** How long a confirmation unlocks security changes. */
const CONFIRMATION_MINUTES = 10

/** Session keys that belong to a sign-in and are cleared with it. */
export const SIGN_IN_KEYS = [
  'auth.email',
  'auth.phone_proven',
  'auth.suggested_name',
  'auth.pending',
  VERSION_KEY,
  CONFIRMED_AT_KEY,
  CONFIRMED_BY_KEY,
  CONFIRM_LINK_KEY,
  INTENDED_KEY,
  REMEMBER_CHOICE_KEY,
  REMEMBERED_KEY,
  FAMILY_KEY,
  REPLACED_TOKEN_KEY,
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
   * Records the "Keep me signed in" box from /login (or the app's social
   * sign-in), for the login that finishes this sign-in. Nothing sent (an
   * older page or app build) leaves the default (see wantsRemember).
   */
  static chooseRemember(session: HttpContext['session'], input: unknown) {
    if (input === undefined || input === null || input === '') return
    session.put(REMEMBER_CHOICE_KEY, input === true || input === '1' || input === 'true')
  }

  /**
   * Whether this sign-in should get a "stay signed in" token: what was chosen
   * on /login, or with no choice, only the iOS app (see mayRememberDevice).
   */
  static wantsRemember(ctx: HttpContext) {
    const choice = ctx.session.get(REMEMBER_CHOICE_KEY)
    return typeof choice === 'boolean' ? choice : mayRememberDevice(ctx.request)
  }

  /**
   * Whether the current session has a "stay signed in" token. Sessions from
   * before this was recorded: the iOS app's always did, browsers' never.
   */
  static isRemembered(ctx: HttpContext) {
    const remembered = ctx.session.get(REMEMBERED_KEY)
    return typeof remembered === 'boolean' ? remembered : mayRememberDevice(ctx.request)
  }

  /**
   * Logs `user` in and records the session version. Use for every login.
   * With "Keep me signed in" (on by default in the iOS app, off in
   * browsers), it also gets a "stay signed in" token, so it isn't signed
   * out whenever the 2-hour session lapses (see wantsRemember).
   */
  static async login(ctx: HttpContext, user: User) {
    const remember = this.wantsRemember(ctx)
    // The token this sign-in gets, if any, starts a family of its own.
    ctx.session.forget(FAMILY_KEY)
    ctx.session.forget(REPLACED_TOKEN_KEY)
    await ctx.auth.use('web').login(user, remember)
    ctx.session.forget(REMEMBER_CHOICE_KEY)
    ctx.session.put(REMEMBERED_KEY, remember)
    ctx.session.put(VERSION_KEY, user.sessionVersion ?? 0)
    // Signing in counts as proving it's you, so security changes right after are allowed.
    // Through an emailed confirm link, it's the "confirm it's you" step itself.
    const link = Number(ctx.session.pull(CONFIRM_LINK_KEY) ?? 0)
    this.markConfirmed(ctx, Date.now() - link < CONFIRMATION_MINUTES * 60_000 ? 'check' : 'sign-in')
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
  static markConfirmed(ctx: HttpContext, by: 'sign-in' | 'check' = 'check') {
    ctx.session.put(CONFIRMED_AT_KEY, Date.now())
    ctx.session.put(CONFIRMED_BY_KEY, by)
  }

  /**
   * Like isRecentlyConfirmed, but a password or social sign-in doesn't
   * count: only a code or emailed link, at sign-in or at "confirm it's you".
   * For changes that skip the current password (replacing a forgotten one),
   * so they always come with proof of the inbox or phone, within minutes.
   */
  static isExplicitlyConfirmed(ctx: HttpContext) {
    return this.isRecentlyConfirmed(ctx) && ctx.session.get(CONFIRMED_BY_KEY) === 'check'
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
    await RememberedSignInService.forgetAll(user)
    // Other devices stop getting notifications too, and fetching mail while closed.
    await PushService.revokeOthers(ctx, user)
    await MailDeviceService.revokeOthers(ctx, user)
    ctx.session.put(VERSION_KEY, user.sessionVersion)
    ctx.session.forget(FAMILY_KEY)
    ctx.session.forget(REPLACED_TOKEN_KEY)
    // This device keeps its own: a remembered session gets a fresh token.
    if (this.isRemembered(ctx)) await ctx.auth.use('web').login(user, true)
  }

  /**
   * A session brought back by a "stay signed in" token starts empty. Its
   * token survived every version bump (bump deletes them all), so it is
   * current: record that, or the version check would sign it straight out.
   */
  static restoredFromRememberToken(ctx: HttpContext, user: User) {
    ctx.session.put(VERSION_KEY, user.sessionVersion ?? 0)
    ctx.session.put(REMEMBERED_KEY, true)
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
    await this.forgetDevice(ctx)
    await RememberedSignInService.forget(ctx)
    await ctx.auth.use('web').logout()
    for (const key of SIGN_IN_KEYS) {
      ctx.session.forget(key)
    }
  }

  /**
   * This device stops getting notifications and mail for the account it's
   * leaving. Before the account goes: chats find its phone by its push
   * registration's token, which goes with the account.
   */
  static async forgetDevice(ctx: HttpContext) {
    await PushService.unregisterCurrent(ctx)
    await MailDeviceService.forgetCurrent(ctx)
  }
}
