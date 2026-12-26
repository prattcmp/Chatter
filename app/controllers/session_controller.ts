import User from '#models/user'
import KnownPhone from '#services/known_phone'
import MagicLinkService from '#services/magic_link_service'
import { appChallenge, handbackPort } from '#services/app_sign_in_service'
import SignInService from '#services/sign_in_service'
import PasswordAuthService from '#services/password_auth_service'
import SessionVersionService, { INTENDED_KEY } from '#services/session_version_service'
import { loginValidator } from '#validators/user'
import { AUTH_EMAIL_KEY } from '#controllers/auth_entry_controller'
import { AUTH_PHONE_KEY } from '#services/phone_login_service'
import { formatPhone } from '#shared/phone'
import { normalizeEmail, phonePasswordId } from '#shared/e2ee/password'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Who's signing in with a password: the email or number entered on /login
 * (kept in the session), and the password id the browser salts with.
 */
function signingInAs(session: HttpContext['session']) {
  const email: string | undefined = session.get(AUTH_EMAIL_KEY)
  if (email) {
    return { via: 'email' as const, value: email, shown: email, passwordId: normalizeEmail(email) }
  }
  const phone: string | undefined = session.get(AUTH_PHONE_KEY)
  if (phone) {
    return {
      via: 'phone' as const,
      value: phone,
      shown: formatPhone(phone),
      passwordId: phonePasswordId(phone),
    }
  }
  return null
}

/**
 * Password step (/login/password, after the email or number on /login) and
 * logout.
 */
export default class SessionController {
  async create({ session, response }: HttpContext) {
    // Reached only through /login, which stores the email or number.
    const account = signingInAs(session)
    if (!account) {
      return response.redirect().toRoute('auth_entry.create')
    }

    return {
      via: account.via,
      identifier: account.shown,
      passwordId: account.passwordId,
      challenge: await PasswordAuthService.issue(session, 'login'),
    }
  }

  async store(ctx: HttpContext) {
    const { request, session } = ctx
    const account = signingInAs(session)
    if (!account) {
      return ctx.response.redirect().toRoute('auth_entry.create')
    }

    const { signature } = await request.validateUsing(loginValidator)

    /**
     * An unknown account, a passwordless one and a wrong password all do the
     * same work (one lookup, one signature check against a stand-in key if
     * needed) and fail the same way, so the response reveals nothing. The
     * signature is over what was typed, so it only matches an account whose
     * password id that is.
     */
    const user = await User.findBy(account.via, account.value)
    const verified = await PasswordAuthService.verify(
      session,
      'login',
      account.passwordId,
      user,
      signature
    )

    // The email or number has served its purpose once the user is in.
    session.forget(AUTH_EMAIL_KEY)
    session.forget(AUTH_PHONE_KEY)
    // Logs in, or holds the sign-in for the 2FA code step.
    return SignInService.signIn(ctx, verified)
  }

  /**
   * "Email me a sign-in link instead" from the password step.
   */
  async sendLink({ request, session, response }: HttpContext) {
    const email: string | undefined = session.get(AUTH_EMAIL_KEY)
    if (!email) {
      return response.redirect().toRoute('auth_entry.create')
    }

    await MagicLinkService.sendFor(email, {
      redirectTo: session.get(INTENDED_KEY),
      appChallenge: appChallenge(request.input('app_challenge')),
      appHandback: handbackPort(request.input('app_handback')),
    })
    MagicLinkService.rememberRequest(session, email)
    return response.redirect().toRoute('auth_entry.check_email')
  }

  async destroy(ctx: HttpContext) {
    // Also forgets the email and other sign-in state, so nothing is left for
    // the next person on this computer. Only the known number stays (encrypted,
    // see KnownPhone); set here too for sign-ins from before it existed.
    KnownPhone.remember(ctx, ctx.auth.user?.phone)
    await SessionVersionService.logout(ctx)
    ctx.response.redirect().toRoute('auth_entry.create')
  }
}
