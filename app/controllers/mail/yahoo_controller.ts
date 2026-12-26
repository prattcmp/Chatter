import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { accountJson } from '#controllers/mail/accounts_controller'
import { runInBackground } from '#services/mail/background'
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
    try {
      const account = await YahooMailService.signIn(auth.getUserOrFail().id, emailAddress, password)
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
