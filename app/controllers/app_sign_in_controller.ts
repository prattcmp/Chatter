import type { HttpContext } from '@adonisjs/core/http'
import User from '#models/user'
import AppSignInService from '#services/app_sign_in_service'
import SignInService from '#services/sign_in_service'
import SessionVersionService from '#services/session_version_service'
import { SUGGESTED_NAME_KEY } from '#controllers/start_controller'
import { AUTH_EMAIL_KEY } from '#controllers/auth_entry_controller'

/**
 * The iOS app's half of social sign-in (see AppSignInService).
 */
export default class AppSignInController {
  /**
   * Where the sign-in sheet ends up. iOS intercepts this URL and hands it to
   * the app before it loads, so this page only shows if something went wrong
   * (for example an old app build).
   */
  async callback({ response }: HttpContext) {
    response.header('Cache-Control', 'no-store')
    return response.send('Return to the Chatter app to finish signing in.')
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
