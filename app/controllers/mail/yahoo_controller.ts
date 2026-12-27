import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { accountJson } from '#controllers/mail/accounts_controller'
import { runInBackground } from '#services/mail/background'
import MailOAuthService from '#services/mail/mail_oauth_service'
import MailSealing, { NOT_CHOSEN, NOT_ENCRYPTED } from '#services/mail/mail_sealing'
import MailSyncService from '#services/mail/mail_sync_service'
import YahooMailService, { YahooSignInError } from '#services/mail/yahoo_mail_service'

const signInValidator = vine.create({
  emailAddress: vine.string().trim().toLowerCase().email().maxLength(254),
  password: vine.string().trim().minLength(1).maxLength(200),
})

/**
 * Connecting Yahoo Mail with an app password (YahooMailService). Yahoo's own
 * sign-in, where this server has it, is MailOAuthController's.
 */
export default class YahooController {
  /** POST /api/mail/yahoo/sign-in {emailAddress, password} → the account. */
  async signIn({ auth, request, response }: HttpContext) {
    const { emailAddress, password } = await request.validateUsing(signInValidator)
    const user = auth.getUserOrFail()
    // Without that word it can only be signed in to again, one that's Always on already.
    const alwaysOn = request.input('alwaysOn') === true
    if (MailSealing.mustChoose(alwaysOn)) {
      const already = await MailOAuthService.existing(user.id, 'yahoo', emailAddress)
      if (!already) return response.conflict(NOT_CHOSEN)
    }
    if (request.input('encrypted') && !(await MailSealing.on(user.id))) {
      return response.conflict(NOT_ENCRYPTED)
    }
    try {
      const account = await YahooMailService.signIn(user.id, emailAddress, password, alwaysOn)
      runInBackground(`first sync of mail account ${account.id}`, () =>
        MailSyncService.sync(account)
      )
      return { account: accountJson(account) }
    } catch (error) {
      if (error instanceof YahooSignInError) {
        return response.unprocessableEntity({ error: error.message })
      }
      throw error
    }
  }
}
