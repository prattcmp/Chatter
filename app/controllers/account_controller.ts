import type { HttpContext } from '@adonisjs/core/http'
import AccountService from '#services/account_service'
import SessionVersionService, { INTENDED_KEY } from '#services/session_version_service'

/** Settings → Security → Delete account. */
export default class AccountController {
  /** The page needs no data: the chats it leaves are in the browser. */
  async show() {
    return {}
  }

  /**
   * Deletes the signed-in account, after a recent "confirm it's you" like
   * other security changes. With `check`, only says whether it could go
   * ahead now, so the browser can ask before leaving any chats.
   */
  async destroy(ctx: HttpContext) {
    if (!SessionVersionService.isRecentlyConfirmed(ctx)) {
      ctx.session.put(INTENDED_KEY, '/settings/account/delete')
      return ctx.response.forbidden({ error: 'confirm', confirmUrl: '/settings/security/confirm' })
    }
    if (ctx.request.input('check')) return { ok: true }
    const user = ctx.auth.getUserOrFail()
    await SessionVersionService.forgetDevice(ctx)
    await AccountService.delete(user)
    // Signed out only once the account is gone: if deleting fails, this
    // session still works, so the browser can tell from /app-state whether
    // an answer that never came back means it went through.
    await SessionVersionService.logout(ctx)
    return { ok: true }
  }
}
