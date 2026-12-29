import config from '@adonisjs/core/services/config'
import KnownPhone from '#services/known_phone'
import MagicLinkService from '#services/magic_link_service'
import { appChallenge, handbackPort } from '#services/app_sign_in_service'
import SessionVersionService, {
  CONFIRM_LINK_KEY,
  INTENDED_KEY,
} from '#services/session_version_service'
import SmsService from '#services/sms_service'
import SignInService from '#services/sign_in_service'
import TwoFactorService from '#services/two_factor_service'
import { oauthFailure, PROVIDER_LABELS } from '#services/social_auth_service'
import PhoneLoginService, { AUTH_PHONE_KEY, PROVEN_PHONE_KEY } from '#services/phone_login_service'
import { formatPhone, isUnsupportedPhone, normalizePhone } from '#shared/phone'
import { formatWait } from '#shared/wait'
import {
  emailValidator,
  phoneCodeValidator,
  phoneValidator,
  twoFactorCodeValidator,
} from '#validators/user'
import type { SocialProvider } from '#config/chatter'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Session key holding the email entered on the sign-in step, read by
 * the password and check-email steps.
 */
export const AUTH_EMAIL_KEY = 'auth.email'

/** Phones and tablets: the phone form comes first there. */
const MOBILE_UA = /Mobi|Android|iPhone|iPad|iPod/i

/**
 * Sign-in when auth is enabled (/login): an email, a phone number or a
 * social provider, then a password step, an emailed magic link or a texted
 * code, then a 2FA code if the account has it on.
 */
export default class AuthEntryController {
  async create({ ally, request, response, session }: HttpContext) {
    const enabled = config.get<SocialProvider[]>('chatter.auth.providers')

    /**
     * Some providers (Microsoft) send failures back here instead of to the
     * callback: /login?error=...&state=... The provider whose state cookie
     * matches is the one that failed. Either way, show a clean /login.
     */
    const { error, state } = request.qs()
    if (error && state) {
      for (const name of enabled) {
        const driver = ally.use(name)
        if (driver.stateMisMatch()) continue
        session.flash('error', oauthFailure(driver, name)!)
        break
      }
      return response.redirect().toRoute('auth_entry.create')
    }

    // Only providers with credentials configured get a button.
    const providers = enabled.map((name) => ({ name, label: PROVIDER_LABELS[name] }))

    // Chat invite links prefill the invitee's email (?email=...).
    const email = request.qs().email
    const prefill = typeof email === 'string' && email.length <= 254 ? email : ''

    /**
     * Phone first on phones (decided here, so the page never flashes the
     * other form). An asked-for method wins, and an invite's email means
     * email. No phone option while texts can't go out at all.
     */
    const canText = SmsService.available
    const asked = request.qs().method
    const method = !canText
      ? 'email'
      : asked === 'phone' || asked === 'email'
        ? asked
        : !prefill && MOBILE_UA.test(request.header('user-agent') ?? '')
          ? 'phone'
          : 'email'

    return { providers, email: prefill, method, canText }
  }

  async store({ request, response, session }: HttpContext) {
    // Remember the email for the next step, so it stays out of the URL.
    const { email } = await request.validateUsing(emailValidator)
    SessionVersionService.chooseRemember(session, request.input('remember'))
    session.put(AUTH_EMAIL_KEY, email)
    session.forget(AUTH_PHONE_KEY)

    /**
     * Same response for every email (existing or not, with or without a
     * password), so this step never reveals whether an account exists. A link
     * is always sent; the next page also offers "use your password instead".
     * POST /login is rate-limited (magicLinkThrottle).
     */
    // From the desktop app, the link also signs the app in when used in the browser.
    await MagicLinkService.sendFor(email, {
      redirectTo: session.get(INTENDED_KEY),
      appChallenge: appChallenge(request.input('app_challenge')),
      appHandback: handbackPort(request.input('app_handback')),
    })
    MagicLinkService.rememberRequest(session, email)
    return response.redirect().toRoute('auth_entry.check_email')
  }

  /**
   * A phone number instead of an email: texts a code that signs in to the
   * account with that number, or makes one. Every number gets the same
   * response, so this never reveals whether it has an account.
   */
  async storePhone(ctx: HttpContext) {
    const { request, response, session } = ctx
    if (!SmsService.available) {
      return response.redirect().toRoute('auth_entry.create')
    }
    const { phone: typed } = await request.validateUsing(phoneValidator)
    const phone = normalizePhone(typed, 'US')
    if (!phone) {
      session.flashInputErrors({
        phone: isUnsupportedPhone(typed, 'US')
          ? 'We can only text US and Canadian numbers for now. Use your email instead.'
          : "That doesn't look like a phone number. Try again, like 555 123 4567.",
      })
      return response.redirect().back()
    }

    const outcome = await PhoneLoginService.sendCode(ctx, phone)
    // Too soon for another, but if this session's last code still works, go
    // on to enter it (the page counts down to the next one).
    if (outcome === 'too_many' && PhoneLoginService.pending(session) !== phone) {
      const wait = Math.max(1, await PhoneLoginService.resendAvailableIn(ctx, phone))
      session.flashInputErrors({
        phone: `Too many codes requested for that number. Try again in ${formatWait(wait)}.`,
      })
      return response.redirect().back()
    }
    if (outcome === 'unavailable') {
      // This month's texts are used up, or the provider failed: the same for
      // every number. Email always works.
      session.flash('error', "We couldn't text that number right now. Use your email instead.")
      return response.redirect().toPath('/login?method=email')
    }

    SessionVersionService.chooseRemember(session, request.input('remember'))
    session.put(AUTH_PHONE_KEY, phone)
    session.forget(AUTH_EMAIL_KEY)
    return response.redirect().toRoute('auth_entry.check_phone')
  }

  /** "Enter the code we texted you." */
  async checkPhone(ctx: HttpContext) {
    const { session, response } = ctx
    const phone: string | undefined = session.get(AUTH_PHONE_KEY)
    if (!phone) return response.redirect().toRoute('auth_entry.create')
    return {
      phone: formatPhone(phone),
      codePending: PhoneLoginService.pending(session) === phone,
      resendIn: await PhoneLoginService.resendAvailableIn(ctx, phone),
    }
  }

  async storeCode(ctx: HttpContext) {
    const { request, response, session } = ctx
    const phone: string | undefined = session.get(AUTH_PHONE_KEY)
    if (!phone) return response.redirect().toRoute('auth_entry.create')

    const { code } = await request.validateUsing(phoneCodeValidator)
    // Read before the code is used: a right code makes this device known.
    const known = KnownPhone.isKnown(ctx, phone)
    const result = await PhoneLoginService.verify(session, code)
    if (!result.ok) {
      session.flashInputErrors({
        code:
          result.reason === 'wrong'
            ? "That code isn't right. Check it and try again."
            : result.reason === 'unavailable'
              ? "We couldn't check that code. Try again in a moment."
              : 'That code has expired. Send a new one.',
      })
      return response.redirect().back()
    }

    /**
     * Numbers change hands, so on a device that hasn't signed in with this
     * number before, a texted code alone doesn't open an account that has
     * another way in: its password, or a link to its email (not shown here,
     * since whoever has the number now may not be its owner).
     */
    const { user } = result
    if (!known && user.hasPassword) {
      session.put(PROVEN_PHONE_KEY, phone)
      return response.redirect().toPath('/login/password')
    }
    if (!known && user.email && user.emailVerifiedAt) {
      session.forget(AUTH_PHONE_KEY)
      await MagicLinkService.send(user.email, 'login', user, {
        redirectTo: session.get(INTENDED_KEY),
      })
      session.flash(
        'success',
        "This number's account has an email too, so we sent a sign-in link there. Open it to finish signing in."
      )
      return response.redirect().toRoute('auth_entry.create')
    }

    session.forget(AUTH_PHONE_KEY)
    KnownPhone.remember(ctx, phone)
    // The code proves the phone, like the one "confirm it's you" texts.
    session.put(CONFIRM_LINK_KEY, Date.now())
    // Logs in, or holds the sign-in for the 2FA code step. New accounts
    // go on to /start to pick a name.
    return SignInService.signIn(ctx, user)
  }

  /**
   * "Check your inbox" screen. Without an email in the session there is
   * nothing to show, so start over.
   */
  async checkEmail({ session, response }: HttpContext) {
    const email: string | undefined = session.get(AUTH_EMAIL_KEY)
    if (!email) {
      return response.redirect().toRoute('auth_entry.create')
    }

    return {
      email,
      resendIn: await MagicLinkService.resendAvailableIn(email),
    }
  }

  /**
   * 2FA code step, reached only through SignInService for accounts with
   * two-factor authentication turned on.
   */
  async verify(ctx: HttpContext) {
    const user = await SignInService.pendingUser(ctx)
    if (!user) {
      return ctx.response.redirect().toRoute('auth_entry.create')
    }
    // Text-only accounts get their code without asking (once per sign-in,
    // while it's valid); accounts with an app too get a button instead.
    const canText = user.hasSmsTwoFactor && SmsService.available
    let textFailed = false
    if (
      canText &&
      !user.hasAuthenticator &&
      !TwoFactorService.textedCodePending(ctx.session, user) &&
      !ctx.session.get('two_factor.auto_texted')
    ) {
      ctx.session.put('two_factor.auto_texted', true)
      textFailed = (await TwoFactorService.sendTextedCode(ctx.session, user)) !== 'sent'
    }
    return {
      hasAuthenticator: user.hasAuthenticator,
      canText,
      // Only the end of the number: whoever is here has the first factor, not the phone.
      phoneEnding: user.twoFactorPhone?.slice(-2) ?? null,
      textSent: TwoFactorService.textedCodePending(ctx.session, user),
      textFailed,
    }
  }

  /** "Text me a code" on the 2FA step. */
  async sendText(ctx: HttpContext) {
    const user = await SignInService.pendingUser(ctx)
    if (!user) return ctx.response.redirect().toRoute('auth_entry.create')
    if (!user.hasSmsTwoFactor || !SmsService.available) {
      return ctx.response.redirect().toRoute('auth_entry.verify')
    }
    const outcome = await TwoFactorService.sendTextedCode(ctx.session, user)
    if (outcome !== 'sent') {
      ctx.session.flash(
        'error',
        outcome === 'too_many'
          ? 'Too many codes sent. Wait a while, or use a recovery code.'
          : "We couldn't text a code. Use a recovery code instead."
      )
    }
    return ctx.response.redirect().toRoute('auth_entry.verify')
  }

  async storeVerify(ctx: HttpContext) {
    const { request, response, session } = ctx
    const user = await SignInService.pendingUser(ctx)
    if (!user) {
      return response.redirect().toRoute('auth_entry.create')
    }

    const { code } = await request.validateUsing(twoFactorCodeValidator)
    if (!(await TwoFactorService.verify(user, code, session))) {
      session.flash('error', 'That code is not valid. Try again.')
      return response.redirect().back()
    }

    return SignInService.completePending(ctx, user)
  }
}
