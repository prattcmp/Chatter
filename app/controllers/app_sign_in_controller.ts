import type { HttpContext } from '@adonisjs/core/http'
import User from '#models/user'
import AppSignInService from '#services/app_sign_in_service'
import SignInService from '#services/sign_in_service'
import SessionVersionService from '#services/session_version_service'
import { SUGGESTED_NAME_KEY } from '#controllers/start_controller'
import { AUTH_EMAIL_KEY } from '#controllers/auth_entry_controller'
import MagicLinkService from '#services/magic_link_service'

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/**
 * The iOS and desktop apps' half of social sign-in (see AppSignInService).
 */
export default class AppSignInController {
  /**
   * Where the sign-in sheet ends up. iOS intercepts this URL and hands it to
   * the app before it loads. The desktop app signs in through the browser,
   * where this page opens the app with a chatter:// link. The token in it is
   * useless without the verifier that app kept (see AppSignInService).
   */
  async callback({ request, response }: HttpContext) {
    response.header('Cache-Control', 'no-store')
    response.header('Referrer-Policy', 'no-referrer')
    const token = String(request.input('token') ?? '')
    if (!/^[\w-]{20,100}$/.test(token)) {
      return response.send('Return to the Chatter app to finish signing in.')
    }
    const link = `chatter://auth/app-callback?token=${token}`
    /**
     * An email sign-in link asked for from the desktop app also signed in
     * this browser (MagicLinkController): `next` is where it goes from here.
     */
    const next = MagicLinkService.safeRedirect(request.input('next'))
    const here = next ? `<p><a href="${escapeHtml(next)}">Or continue in this browser</a></p>` : ''
    response.type('html')
    return response.send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Chatter</title>` +
        `<meta name="viewport" content="width=device-width, initial-scale=1" />` +
        `<meta http-equiv="refresh" content="0;url=${link}" /></head>` +
        `<body><p>You can go back to Chatter now.</p>` +
        `<p><a href="${link}">Open Chatter</a></p>${here}</body></html>`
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
