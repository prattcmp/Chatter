import type { HttpContext } from '@adonisjs/core/http'
import SignInEmailService from '#services/sign_in_email_service'
import MagicLinkService from '#services/magic_link_service'
import SessionVersionService from '#services/session_version_service'
import { emailValidator } from '#validators/user'

const EXPIRED_MESSAGE = 'That link has expired or was already used. Send a new one.'

/**
 * Settings → Email: adding or changing the email you sign in with. The
 * email is saved only once the link sent to it is opened (see SignInEmailService).
 *
 * Opening the link (GET) shows a page that submits itself (POST) when this
 * browser is signed in to the account that asked; only the POST uses the
 * link, so email scanners that fetch it can't use it up.
 */
export default class SignInEmailController {
  async show({ auth, session }: HttpContext) {
    const user = auth.getUserOrFail()
    const pending = SignInEmailService.pending(session)
    return {
      email: user.email,
      pendingEmail: pending,
      resendIn: pending ? await SignInEmailService.resendAvailableIn(pending) : 0,
    }
  }

  async sendLink(ctx: HttpContext) {
    const { request, response, session, auth } = ctx
    const user = auth.getUserOrFail()
    const { email } = await request.validateUsing(emailValidator)
    if (email === user.email) {
      session.flashInputErrors({ email: 'That is already your email.' })
      return response.redirect().back()
    }
    if ((await SignInEmailService.sendLink(ctx, user, email)) === 'too_many') {
      session.flashInputErrors({ email: 'Too many links went to that email. Try again later.' })
      return response.redirect().back()
    }
    return response.redirect().toRoute('sign_in_email.show')
  }

  /** Back to entering an email (a typo, or the link never came). */
  async cancel({ response, session }: HttpContext) {
    SignInEmailService.cancel(session)
    return response.redirect().toRoute('sign_in_email.show')
  }

  async showConfirm({ params, auth, session, response }: HttpContext) {
    const token = await MagicLinkService.find(String(params.token))
    if (!token || token.purpose !== 'add_email') {
      session.flash('error', EXPIRED_MESSAGE)
      return response.redirect().toRoute('security.show')
    }
    return {
      token: String(params.token),
      email: token.email,
      // Signed in to some other account: the page says so instead of continuing.
      wrongAccount: !SignInEmailService.belongsTo(token, auth.user),
    }
  }

  async confirm(ctx: HttpContext) {
    const { params, auth, session, response } = ctx
    const user = auth.getUserOrFail()
    const found = await MagicLinkService.find(String(params.token))
    if (!found || found.purpose !== 'add_email') {
      session.flash('error', EXPIRED_MESSAGE)
      return response.redirect().toRoute('security.show')
    }
    // Checked before using the link up, so the right account can still use it.
    if (!SignInEmailService.belongsTo(found, user)) {
      session.flash('error', 'Sign in to the account that asked for this link, then open it again.')
      return response.redirect().toRoute('security.show')
    }
    const token = await MagicLinkService.consume(String(params.token))
    if (!token) {
      session.flash('error', EXPIRED_MESSAGE)
      return response.redirect().toRoute('security.show')
    }

    const outcome = await SignInEmailService.confirm(session, user, token.email)
    if (outcome === 'taken') {
      session.flash(
        'error',
        `${token.email} is already attached to an account. Remove it there or delete that account, then try again.`
      )
      return response.redirect().toRoute('security.show')
    }
    // The email signs in to the account now, so like a new phone number,
    // every other session is signed out (and their sign-in links cancelled).
    await SessionVersionService.bump(ctx, user)
    session.flash('success', 'Email saved.')
    return response.redirect().toRoute('security.show')
  }
}
