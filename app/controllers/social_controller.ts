import config from '@adonisjs/core/services/config'
import { errors } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import type { SocialProvider } from '#config/chatter'
import SignInService from '#services/sign_in_service'
import { SUGGESTED_NAME_KEY } from '#controllers/start_controller'
import MagicLinkService from '#services/magic_link_service'
import SessionVersionService, { INTENDED_KEY } from '#services/session_version_service'
import { AUTH_EMAIL_KEY } from '#controllers/auth_entry_controller'
import AppSignInService, { type AppSignInResult } from '#services/app_sign_in_service'
import SocialAuthService, {
  oauthFailure,
  PROVIDER_LABELS,
  SocialEmailUnconfirmed,
  SocialLoginRefused,
} from '#services/social_auth_service'

/**
 * "Continue with Google / Microsoft / Facebook" (OAuth redirect and callback).
 */
export default class SocialController {
  /**
   * Reads :provider from the URL. Unknown or unconfigured providers are a 404.
   */
  private provider({ params, request }: HttpContext): SocialProvider {
    const enabled = config.get<SocialProvider[]>('chatter.auth.providers')
    if (!enabled.includes(params.provider)) {
      throw new errors.E_ROUTE_NOT_FOUND([request.method(), request.url()])
    }
    return params.provider
  }

  /** ?remember=1|0: the "Keep me signed in" box on /login. */
  async redirect(ctx: HttpContext) {
    const provider = this.provider(ctx)
    SessionVersionService.chooseRemember(ctx.session, ctx.request.qs().remember)
    return ctx.ally.use(provider).redirect()
  }

  /**
   * Where the iOS app's sign-in sheet starts (?challenge=…, see
   * AppSignInService). Records the challenge in the sheet's session, then
   * continues like a browser would. A separate route, because redirects
   * forward the query string and the provider's URL must not get it.
   */
  async appRedirect(ctx: HttpContext) {
    const provider = this.provider(ctx)
    AppSignInService.begin(ctx)
    return ctx.response.redirect().withQs(false).toPath(`/auth/${provider}/redirect`)
  }

  async callback(ctx: HttpContext) {
    const { ally, session, response } = ctx
    const provider = this.provider(ctx)
    const driver = ally.use(provider)
    const label = PROVIDER_LABELS[provider]

    /**
     * From the iOS app, the result is parked for the app's WebView instead
     * of applied here: this is the sign-in sheet's own session (see
     * AppSignInService). From a browser, it's applied directly.
     *
     * Every redirect uses withQs(false): this request's query string is the
     * provider's `code` and `state`, which must not follow the user around.
     */
    const appChallenge = AppSignInService.takeChallenge(ctx)
    const handback = AppSignInService.takeHandback(ctx)
    const finish = async (result: AppSignInResult) => {
      if (appChallenge) {
        const url = await AppSignInService.park(appChallenge, result, handback)
        return response.redirect().withQs(false).toPath(url)
      }
      switch (result.outcome) {
        case 'sign_in':
          // Prefills the name on /start if this account hasn't confirmed one yet.
          if (!result.user.fullName && result.suggestedName) {
            session.put(SUGGESTED_NAME_KEY, result.suggestedName)
          }
          return SignInService.signIn(ctx, result.user)
        case 'check_email':
          session.put(AUTH_EMAIL_KEY, result.email)
          return response.redirect().withQs(false).toRoute('auth_entry.check_email')
        case 'failed':
          // Every failure returns to the entry page with a toast.
          session.flash('error', result.message)
          return response.redirect().withQs(false).toRoute('auth_entry.create')
      }
    }
    const fail = (message: string) => finish({ outcome: 'failed', message })

    const failure = oauthFailure(driver, provider)
    if (failure) return fail(failure)

    try {
      // Finds, links or creates the local user for this provider identity.
      const { user, suggestedName } = await SocialAuthService.resolveUser(
        provider,
        await driver.user()
      )
      return finish({ outcome: 'sign_in', user, suggestedName: suggestedName ?? null })
    } catch (error) {
      /**
       * The provider didn't verify the email: email a link (login or signup,
       * like /login does) that links this identity once it's used. Same
       * response whether or not an account exists.
       */
      if (error instanceof SocialEmailUnconfirmed) {
        const sent = await MagicLinkService.sendFor(error.email, {
          socialLink: error.link,
          redirectTo: session.get(INTENDED_KEY),
        })
        MagicLinkService.rememberRequest(session, error.email)
        // Inside the cooldown the earlier link (without this identity) is the
        // only one, so say so rather than pretend this sign-in was linked.
        if (!sent) {
          return fail(`We just emailed ${error.email} a link. Try ${label} again in a minute.`)
        }
        return finish({ outcome: 'check_email', email: error.email })
      }
      // Refusals carry a user-facing message; anything else is a real error.
      if (error instanceof SocialLoginRefused) return fail(error.message)
      throw error
    }
  }
}
