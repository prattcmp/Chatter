import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import type { Authenticators } from '@adonisjs/auth/types'
import DefaultUserService from '#services/default_user_service'
import { errors as authErrors } from '@adonisjs/auth'
import SessionVersionService, { INTENDED_KEY } from '#services/session_version_service'

export default class AuthMiddleware {
  /**
   * Signed-out visitors go to /start (name, when auth is disabled) or
   * /login (sign-in, when auth is enabled).
   */
  get redirectTo() {
    return DefaultUserService.isActive() ? '/start' : '/login'
  }

  async handle(
    ctx: HttpContext,
    next: NextFn,
    options: { guards?: (keyof Authenticators)[] } = {}
  ) {
    /**
     * With auth disabled, log in as the default user once it exists. Until
     * then, regular auth below redirects to the entry page for the name.
     */
    if (DefaultUserService.isActive() && !(await ctx.auth.check())) {
      const user = await DefaultUserService.find()
      if (user) {
        await SessionVersionService.login(ctx, user)
      }
    }

    try {
      await ctx.auth.authenticateUsing(options.guards, { loginRoute: this.redirectTo })
    } catch (error) {
      // Remember the page (not data asked for by one), so signing in (by any method) returns here.
      const page = ctx.request.method() === 'GET' && !ctx.request.url().startsWith('/api/')
      if (error instanceof authErrors.E_UNAUTHORIZED_ACCESS && page) {
        const url = new URL(ctx.request.url(true), 'http://localhost')
        ctx.session.put(INTENDED_KEY, `${url.pathname}${url.search}`)
      }
      throw error
    }

    /**
     * Accounts that haven't confirmed a name yet can't use the app until they
     * do (/start has no auth middleware, so this can't loop). Logout is
     * exempt so nobody gets stuck.
     */
    if (
      !DefaultUserService.isActive() &&
      !ctx.auth.user?.fullName &&
      ctx.route?.name !== 'session.destroy'
    ) {
      return ctx.response.redirect().toRoute('start.create')
    }

    return next()
  }
}
