import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import DefaultUserService from '#services/default_user_service'
import RememberedSignInService from '#services/remembered_sign_in_service'
import SessionVersionService from '#services/session_version_service'

/**
 * Silent auth middleware can be used as a global middleware to silent check
 * if the user is logged-in or not.
 *
 * The request continues as usual, even when the user is not logged-in.
 */
export default class SilentAuthMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    // The session lapsed, and this device's "stay signed in" token brings it back.
    const restored = await RememberedSignInService.restore(ctx)
    if (restored) SessionVersionService.restoredFromRememberToken(ctx, restored)

    await ctx.auth.check()

    /**
     * Drop sessions that are no longer valid:
     * - signed out elsewhere (password or 2FA changed),
     * - brought back by a "stay signed in" token that turned out to be copied, or
     * - for an account of the other mode (AUTH_ENABLED was switched), so the
     *   default account and real accounts never share data.
     */
    const user = ctx.auth.user
    if (
      user &&
      (!SessionVersionService.isCurrent(ctx, user) ||
        !DefaultUserService.belongsToMode(user) ||
        (!restored && !(await RememberedSignInService.isCurrent(ctx))))
    ) {
      await SessionVersionService.logout(ctx)
    }

    return next()
  }
}
