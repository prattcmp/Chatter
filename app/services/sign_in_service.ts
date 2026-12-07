import { DateTime } from 'luxon'
import type { HttpContext } from '@adonisjs/core/http'
import { errors as authErrors } from '@adonisjs/auth'
import User from '#models/user'
import DefaultUserService from '#services/default_user_service'
import SessionVersionService, { INTENDED_KEY } from '#services/session_version_service'

/** Session key for a sign-in that is waiting for its 2FA code. */
const PENDING_KEY = 'auth.pending'
const PENDING_MINUTES = 10

/** Where to send the user after signing in. */
type SignInDestination = 'chats' | 'start.create'

type Pending = { userId: number; redirectRoute: SignInDestination; expiresAt: string }

/**
 * The single gate every sign-in method goes through (password, magic link,
 * social). Users with 2FA are only logged in after entering their code.
 */
export default class SignInService {
  /**
   * Users who haven't confirmed a name yet (their first sign-in, even if an
   * earlier one was abandoned) go to /start; everyone else to the app.
   */
  static destinationFor(user: User): SignInDestination {
    return user.fullName ? 'chats' : 'start.create'
  }

  static async signIn(ctx: HttpContext, user: User) {
    // Backstop: the default account never signs in while auth is enabled.
    if (!DefaultUserService.belongsToMode(user)) {
      throw new authErrors.E_INVALID_CREDENTIALS('Invalid user credentials')
    }

    const redirectRoute = this.destinationFor(user)

    if (!user.hasTwoFactor) {
      await SessionVersionService.login(ctx, user)
      return this.redirectAfterSignIn(ctx, redirectRoute)
    }

    // Hold the sign-in until the code is entered on /login/verify.
    const pending: Pending = {
      userId: user.id,
      redirectRoute,
      expiresAt: DateTime.now().plus({ minutes: PENDING_MINUTES }).toISO()!,
    }
    ctx.session.put(PENDING_KEY, pending)
    // A new sign-in: text-only accounts get a fresh code on the next page.
    ctx.session.forget('two_factor.auto_texted')
    return ctx.response.redirect().withQs(false).toRoute('auth_entry.verify')
  }

  /** The user waiting for 2FA, or null if nothing is pending or it expired. */
  static async pendingUser(ctx: HttpContext) {
    const pending: Pending | undefined = ctx.session.get(PENDING_KEY)
    if (!pending || DateTime.fromISO(pending.expiresAt) < DateTime.now()) {
      ctx.session.forget(PENDING_KEY)
      return null
    }
    return User.find(pending.userId)
  }

  /** Finishes a pending sign-in after a valid code. Returns where to go next. */
  static async completePending(ctx: HttpContext, user: User) {
    const pending: Pending = ctx.session.get(PENDING_KEY)
    ctx.session.forget(PENDING_KEY)
    await SessionVersionService.login(ctx, user)
    return this.redirectAfterSignIn(ctx, pending.redirectRoute)
  }

  /**
   * Goes to the page the user was heading to (e.g. a security change that
   * asked them to confirm it's them), or else `route`. Users still on the
   * name step always go there first. Only same-site paths are followed, so
   * the stored value can't send anyone to another site.
   *
   * The current query string is never forwarded (config/app.ts forwards it
   * by default): after OAuth it holds the provider's `code` and `state`.
   */
  static redirectAfterSignIn(ctx: HttpContext, route: SignInDestination) {
    const intended: string | undefined = ctx.session.pull(INTENDED_KEY)
    const sameSite = intended?.startsWith('/') && !intended.startsWith('//')
    if (route === 'chats' && intended && sameSite) {
      return ctx.response.redirect().withQs(false).toPath(intended)
    }
    return ctx.response.redirect().withQs(false).toRoute(route)
  }

  /** The 2FA throttle keys on the pending user. */
  static pendingUserId(ctx: HttpContext) {
    const pending: Pending | undefined = ctx.session?.get(PENDING_KEY)
    return pending?.userId ?? ''
  }
}
