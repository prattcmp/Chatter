import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import SessionVersionService, { INTENDED_KEY } from '#services/session_version_service'

/**
 * Guards security changes (password, 2FA, recovery codes): the user must have
 * proved it's them within the last few minutes. Otherwise they're sent to
 * confirm (password, authenticator code or an emailed link), then back here.
 */
export default class RecentlyConfirmedMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    if (SessionVersionService.isRecentlyConfirmed(ctx)) {
      return next()
    }

    // Return to this page afterward (for a form post, the page it was on).
    // Only the path is kept: the Referer header is a full URL.
    const source =
      ctx.request.method() === 'GET' ? ctx.request.url(true) : ctx.request.header('referer')
    if (source) {
      const url = new URL(source, 'http://localhost')
      ctx.session.put(INTENDED_KEY, `${url.pathname}${url.search}`)
    }
    return ctx.response.redirect().toRoute('security.confirm')
  }
}
