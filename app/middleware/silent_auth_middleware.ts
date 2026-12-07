import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import DefaultUserService from '#services/default_user_service'
import SessionVersionService from '#services/session_version_service'

/**
 * Silent auth middleware can be used as a global middleware to silent check
 * if the user is logged-in or not.
 *
 * The request continues as usual, even when the user is not logged-in.
 */
export default class SilentAuthMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    await ctx.auth.check()

    // The iOS app's session lapsed and its "stay signed in" token restored it.
    const guard = ctx.auth.use('web')
    if (guard.viaRemember && guard.user) {
      SessionVersionService.restoredFromRememberToken(ctx, guard.user)
    }

    /**
     * Drop sessions that are no longer valid:
     * - signed out elsewhere (password or 2FA changed), or
     * - for an account of the other mode (AUTH_ENABLED was switched), so the
     *   default account and real accounts never share data.
     */
    const user = ctx.auth.user
    if (
      user &&
      (!SessionVersionService.isCurrent(ctx, user) || !DefaultUserService.belongsToMode(user))
    ) {
      await SessionVersionService.logout(ctx)
    }

    return next()
  }
}
