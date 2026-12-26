import type { HttpContext } from '@adonisjs/core/http'
import User from '#models/user'
import AppSignInService from '#services/app_sign_in_service'
import SignInService from '#services/sign_in_service'
import SessionVersionService from '#services/session_version_service'
import { SUGGESTED_NAME_KEY } from '#controllers/start_controller'
import { AUTH_EMAIL_KEY } from '#controllers/auth_entry_controller'
import MagicLinkService from '#services/magic_link_service'
import { handbackPort } from '#services/app_sign_in_service'
import { plainPage } from '#services/plain_page'

/**
 * The iOS and desktop apps' half of social sign-in (see AppSignInService).
 */
export default class AppSignInController {
  /**
   * Where the sign-in sheet ends up. iOS intercepts this URL and hands it to
   * the app before it loads. The desktop app signs in through the browser:
   * this page sends it to the app's listener on 127.0.0.1 (`port`, see
   * handbackPort), or, from builds without one, opens a chatter:// link.
   * The token is useless without the verifier that app kept.
   */
  async callback(ctx: HttpContext) {
    const { request, response } = ctx
    response.header('Cache-Control', 'no-store')
    response.header('Referrer-Policy', 'no-referrer')
    response.type('html')
    const token = String(request.input('token') ?? '')
    if (!/^[\w-]{20,100}$/.test(token)) {
      return response.send(
        plainPage(ctx, {
          title: 'Back to Chatter',
          body: '<p>Return to the Chatter app to finish.</p>',
        })
      )
    }
    const port = handbackPort(request.input('port'))
    const link = port
      ? `http://127.0.0.1:${port}/handback?token=${token}`
      : `chatter://auth/app-callback?token=${token}`
    /**
     * An email sign-in link asked for from the desktop app also signed in
     * this browser (MagicLinkController): `next` is where it goes from here.
     */
    const next = MagicLinkService.safeRedirect(request.input('next'))
    return response.send(
      plainPage(ctx, {
        title: 'Back to Chatter',
        body: '<p>You can go back to Chatter now; it finishes there.</p>',
        actions: [
          { label: 'Open Chatter', href: link },
          ...(next ? [{ label: 'Continue in this browser', href: next, secondary: true }] : []),
        ],
        note: 'If nothing happens, open the Chatter app yourself.',
        refreshTo: link,
      })
    )
  }

  /**
   * The app's WebView picks up the result with the token and its verifier,
   * then continues exactly like a browser sign-in would (2FA, name step...).
   * `remember` is the "Keep me signed in" box: the sheet had its own session.
   */
  async handoff(ctx: HttpContext) {
    const { request, session, response } = ctx
    SessionVersionService.chooseRemember(session, request.input('remember'))
    const result = await AppSignInService.redeem(request.input('token'), request.input('verifier'))

    if (result?.outcome === 'sign_in' && result.userId) {
      const user = await User.find(result.userId)
      if (user) {
        if (!user.fullName && result.suggestedName) {
          session.put(SUGGESTED_NAME_KEY, result.suggestedName)
        }
        return SignInService.signIn(ctx, user)
      }
    }
    if (result?.outcome === 'check_email' && result.email) {
      session.put(AUTH_EMAIL_KEY, result.email)
      return response.redirect().toRoute('auth_entry.check_email')
    }

    session.flash('error', result?.message ?? 'That sign-in expired. Please try again.')
    return response.redirect().toRoute('auth_entry.create')
  }
}
