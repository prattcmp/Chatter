import type { HttpContext } from '@adonisjs/core/http'
import config from '@adonisjs/core/services/config'
import UserTransformer from '#transformers/user_transformer'
import LegalPages from '#services/legal_pages'
import SmsService from '#services/sms_service'
import SessionVersionService from '#services/session_version_service'

/**
 * What every screen of the app needs to know, fetched once when it starts
 * (and after signing in or out) instead of with each page: who is signed in
 * and how this server is set up. The app keeps the last answer, so it can
 * open offline.
 */
export default class AppStateController {
  async show(ctx: HttpContext) {
    const { auth, serialize } = ctx
    return {
      // Lets the app hide sign-in, sign-up and logout UI when auth is disabled.
      authEnabled: config.get<boolean>('chatter.auth.enabled'),
      user: auth.user
        ? await serialize.withoutWrapping(UserTransformer.transform(auth.user))
        : null,
      // Whether this session stays signed in ("Keep me signed in"). The
      // iOS app offers its Face ID lock only then.
      remembered: !!auth.user && SessionVersionService.isRemembered(ctx),
      // Whether texts can go out at all (phone sign-in and settings).
      smsEnabled: SmsService.available,
      // Which of the operator's Terms and Privacy Policy exist, to link to them.
      legal: LegalPages.available(),
    }
  }
}
