import User from '#models/user'
import KnownPhone from '#services/known_phone'
import MagicLinkService from '#services/magic_link_service'
import { appChallenge, handbackPort } from '#services/app_sign_in_service'
import SignInService from '#services/sign_in_service'
import PasswordAuthService from '#services/password_auth_service'
import SessionVersionService, { INTENDED_KEY } from '#services/session_version_service'
import { loginValidator } from '#validators/user'
import { AUTH_EMAIL_KEY } from '#controllers/auth_entry_controller'
import { AUTH_PHONE_KEY, PROVEN_PHONE_KEY } from '#services/phone_login_service'
import { formatPhone } from '#shared/phone'
import { normalizeEmail, passwordIdKind, phonePasswordId } from '#shared/e2ee/password'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Who's signing in with a password: the email or number entered on /login
 * (kept in the session), and the password id that goes with it. An account's
 * own can be another one, if it signed up with something else.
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
 * The account at the number being signed in with, once this session brought
 * back the code texted to it. Until then, nothing about it may be told.
 */
async function provenPhoneUser(session: HttpContext['session']) {
  const phone: string | undefined = session.get(AUTH_PHONE_KEY)
  if (session.get(AUTH_EMAIL_KEY) || !phone || session.get(PROVEN_PHONE_KEY) !== phone) return null
  return User.findBy('phone', phone)
}

const emailOf = (user: User | null) => (user?.emailVerifiedAt ? user.email : null)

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

    /**
     * A password only works with the email or number the account signed up
     * with (User.passwordId). Anyone can say theirs was another one. We only
     * say so ourselves to someone who proved the number, and then just which
     * kind it was: numbers change hands, so never the address itself.
     */
    const proven = await provenPhoneUser(session)
    const elsewhere = proven && proven.passwordId !== account.passwordId

    return {
      via: account.via,
      identifier: account.shown,
      passwordId: account.passwordId,
      signedUpWith: elsewhere ? passwordIdKind(proven.passwordId) : null,
      canEmailLink: account.via === 'email' || emailOf(proven) !== null,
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
     * signature is over the email or number the person signed up with: what
     * was entered on /login, unless they typed another one with the password.
     */
    const user = await User.findBy(account.via, account.value)
    const verified = await PasswordAuthService.verify(
      session,
      'login',
      user?.passwordId ?? account.passwordId,
      user,
      signature
    )

    // The email or number has served its purpose once the user is in.
    session.forget(AUTH_EMAIL_KEY)
    session.forget(AUTH_PHONE_KEY)
    session.forget(PROVEN_PHONE_KEY)
    // Logs in, or holds the sign-in for the 2FA code step.
    return SignInService.signIn(ctx, verified)
  }

  /**
   * "Email me a sign-in link instead" from the password step.
   */
  async sendLink({ request, session, response }: HttpContext) {
    const email: string | undefined = session.get(AUTH_EMAIL_KEY)
    const options = {
      redirectTo: session.get(INTENDED_KEY),
      appChallenge: appChallenge(request.input('app_challenge')),
      appHandback: handbackPort(request.input('app_handback')),
    }
    if (!email) {
      /**
       * Signing in with a number: its code was right, and the link goes to
       * the account's own email, not shown here (as in storeCode).
       */
      const user = await provenPhoneUser(session)
      const own = emailOf(user)
      if (!user || !own) return response.redirect().toRoute('auth_entry.create')
      await MagicLinkService.send(own, 'login', user, options)
      session.flash(
        'success',
        "We sent a sign-in link to this account's email. Open it to finish signing in."
      )
      return response.redirect().toRoute('session.create')
    }

    await MagicLinkService.sendFor(email, options)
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
