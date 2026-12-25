import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import LocalMailMode from '#services/local_mail_mode'
import { markLocalMailRequest } from '#services/local_mail_requests'

/**
 * In local mail mode (services/local_mail_mode.ts), the first thing every
 * request meets: the Email tab's data only for the app holding the token,
 * the browser's half of OAuth sign-in and the health check open, nothing
 * else at all. Off otherwise.
 */
export default class LocalMailGateMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    if (!LocalMailMode.enabled) return next()
    const { request, response } = ctx
    const access = LocalMailMode.access(request.url())

    if (access === 'open') return next()
    if (access === 'none') return response.notFound({ error: 'Not served here.' })
    // CORS preflights carry no Authorization header; the CORS middleware answers them.
    if (request.method() === 'OPTIONS') return next()
    if (!LocalMailMode.tokenMatches(request.header('authorization'))) {
      return response.unauthorized({ error: 'This mail engine belongs to another app.' })
    }
    markLocalMailRequest(request.request)
    await LocalMailMode.ensureUser()
    return next()
  }
}
