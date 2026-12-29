import { DateTime } from 'luxon'
import User from '#models/user'
import SocialAccount from '#models/social_account'
import MagicLinkService from '#services/magic_link_service'
import SignInService from '#services/sign_in_service'
import AppSignInService from '#services/app_sign_in_service'
import { isBundledApp } from '#services/native_app'
import DefaultUserService from '#services/default_user_service'
import { AUTH_EMAIL_KEY } from '#controllers/auth_entry_controller'
import { SUGGESTED_NAME_KEY } from '#controllers/start_controller'
import { CONFIRM_LINK_KEY, INTENDED_KEY } from '#services/session_version_service'
import type { SocialProvider } from '#config/chatter'
import type AuthToken from '#models/auth_token'
import type { HttpContext } from '@adonisjs/core/http'

const EXPIRED_MESSAGE = 'That link has expired or was already used. Request a new one.'

/**
 * Handles emailed magic links (signup, login, and confirming an email for a
 * social sign-in).
 *
 * Opening the link (GET) renders a page that submits itself (POST) right
 * away, so the user lands back where they were without a click. The token is
 * only used by the POST: email security scanners fetch links but don't run
 * the page's script, so they can't use up the link, and a page on another
 * site can't sign someone in, because it can't pass the CSRF check.
 */
export default class MagicLinkController {
  /**
   * The token, unless it's unknown, expired, for the default account, or an
   * add-email link (those add an email to the account that asked, on their
   * own page, and must never sign in or create an account).
   */
  private usable(token: AuthToken | null) {
    // The default account isn't usable while auth is enabled.
    if (!token || token.purpose === 'add_email') return null
    return token.email !== DefaultUserService.email() ? token : null
  }

  async show({ params, session, response, auth }: HttpContext) {
    const token = this.usable(await MagicLinkService.find(String(params.token)))
    if (!token) {
      session.flash('error', EXPIRED_MESSAGE)
      return response.redirect().toRoute('auth_entry.create')
    }

    /**
     * The page signs in by itself only when this browser asked for the link
     * and isn't signed in to another account. Otherwise it asks first, so a
     * link that someone requested for their own email and sent to the user
     * can't sign them in to that account without them noticing.
     */
    const signedInAs = auth.user?.email ?? null
    const autoSubmit =
      MagicLinkService.requestedHere(session, token.email) &&
      (signedInAs === null || signedInAs === token.email)

    // Shows which account this signs in to, so a planted link is noticeable.
    return { token: String(params.token), email: token.email, autoSubmit, signedInAs }
  }

  async store(ctx: HttpContext) {
    const { params, session, response } = ctx
    // Consuming deletes the token, so each link works only once.
    const token = this.usable(await MagicLinkService.consume(String(params.token)))
    if (!token) {
      session.flash('error', EXPIRED_MESSAGE)
      return response.redirect().toRoute('auth_entry.create')
    }

    /**
     * Using the link proves ownership of the email, so it's both the signup
     * confirmation and the email verification.
     */
    let user = await User.findBy('email', token.email)
    if (!user) {
      user = await User.create({ email: token.email, emailVerifiedAt: DateTime.now() })
    } else if (!user.emailVerifiedAt) {
      user.emailVerifiedAt = DateTime.now()
      await user.save()
    }

    // A social sign-in that was waiting for this email to be confirmed.
    if (token.provider && token.providerUserId) {
      await SocialAccount.firstOrCreate(
        { provider: token.provider as SocialProvider, providerUserId: token.providerUserId },
        { userId: user.id }
      )
      if (!user.fullName && token.suggestedName) {
        session.put(SUGGESTED_NAME_KEY, token.suggestedName)
      }
    }

    session.forget(AUTH_EMAIL_KEY)

    // Back to the page they were heading to when they asked for the link.
    // The token's copy wins: it also works when the link opens in another browser.
    if (token.redirectTo) {
      session.put(INTENDED_KEY, token.redirectTo)
    }
    // Any link proves the inbox, just like the one "confirm it's you" sends:
    // the sign-in it finishes counts as that step (see CONFIRM_LINK_KEY).
    session.put(CONFIRM_LINK_KEY, Date.now())

    // Accounts without a confirmed name go to /start; returning users straight in.
    const signedIn = await SignInService.signIn(ctx, user)
    // Pasted into the app, or opened by the iPhone app: signed in right there.
    if (!token.appChallenge || isBundledApp(ctx.request)) return signedIn

    /**
     * Asked for from the desktop app: the browser is signed in as usual, and
     * the same sign-in is parked for the app, which opens with a chatter://
     * link (or takes it on its handback port) and redeems it with the
     * verifier it kept (AppSignInService). The link alone is useless, so
     * someone who asked for a link to your email from their own app still
     * gets nothing. Each side does its own 2FA.
     */
    const handoff = await AppSignInService.park(
      token.appChallenge,
      { outcome: 'sign_in', user, suggestedName: token.suggestedName },
      token.appHandback
    )
    const next = MagicLinkService.safeRedirect(String(response.getHeader('location') ?? '')) ?? '/'
    return response
      .redirect()
      .withQs(false)
      .toPath(`${handoff}&next=${encodeURIComponent(next)}`)
  }
}
