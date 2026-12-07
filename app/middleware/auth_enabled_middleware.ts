import { errors } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import DefaultUserService from '#services/default_user_service'

/**
 * Hides auth-only routes (login, magic links, social login) when auth is
 * disabled. The routes stay registered so generated route types don't
 * depend on the environment.
 */
export default class AuthEnabledMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    if (DefaultUserService.isActive()) {
      throw new errors.E_ROUTE_NOT_FOUND([ctx.request.method(), ctx.request.url()])
    }

    return next()
  }
}
