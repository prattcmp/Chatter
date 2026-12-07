import type { HttpContext } from '@adonisjs/core/http'
import InviteMailService from '#services/invite_mail_service'

/**
 * Silencing invite emails, from the link in one. Opening the link only
 * shows a page (mail scanners prefetch links); the button there posts.
 * Mail apps' own "Unsubscribe" buttons post to the one-click URL instead
 * (RFC 8058), without cookies, so that route skips CSRF.
 *
 * The key in the URL is an HMAC of the address, so these pages reveal
 * nothing about it, or about whether it has an account.
 */
export default class InvitesController {
  async show({ params, inertia, response }: HttpContext) {
    if (!InviteMailService.isKey(params.key)) return response.notFound()
    return inertia.render('invites/stop', {
      emailKey: params.key,
      stopped: await InviteMailService.isStopped(params.key),
    })
  }

  async stop({ params, response }: HttpContext) {
    if (!InviteMailService.isKey(params.key)) return response.notFound()
    await InviteMailService.stop(params.key)
    return response.redirect().toRoute('invites.show', { key: params.key })
  }

  async resume({ params, response }: HttpContext) {
    if (!InviteMailService.isKey(params.key)) return response.notFound()
    await InviteMailService.resume(params.key)
    return response.redirect().toRoute('invites.show', { key: params.key })
  }

  /** RFC 8058 one-click unsubscribe, posted by mail apps. */
  async oneClick({ params, response }: HttpContext) {
    if (!InviteMailService.isKey(params.key)) return response.notFound()
    await InviteMailService.stop(params.key)
    return response.noContent()
  }
}
