import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { accountJson } from '#controllers/mail/accounts_controller'
import { runInBackground } from '#services/mail/background'
import GmailMailService, { GmailSignInError } from '#services/mail/gmail_mail_service'
import { NotConnectedError } from '#services/mail/mail_oauth_service'
import MailSealing, { NOT_CHOSEN, NOT_ENCRYPTED } from '#services/mail/mail_sealing'
import MailSyncService from '#services/mail/mail_sync_service'

const signInValidator = vine.create({
  emailAddress: vine.string().trim().toLowerCase().email().maxLength(254),
  password: vine.string().trim().minLength(1).maxLength(200),
})

/**
 * Connecting Gmail with an app password (GmailMailService), for when
 * signing in with Google (MailOAuthController) doesn't work.
 */
export default class GmailController {
  /** POST /api/mail/gmail/sign-in {emailAddress, password} → the account. */
  async signIn({ auth, request, response }: HttpContext) {
    const { emailAddress, password } = await request.validateUsing(signInValidator)
    const user = auth.getUserOrFail()
    // Without that word it can only be signed in to again, one that's Always on already.
    const alwaysOn = request.input('alwaysOn') === true
    if (MailSealing.mustChoose(alwaysOn)) {
      const already = await GmailMailService.existing(user.id, emailAddress)
      if (!already) return response.conflict(NOT_CHOSEN)
    }
    if (request.input('encrypted') && !(await MailSealing.on(user.id))) {
      return response.conflict(NOT_ENCRYPTED)
    }
    try {
      const account = await GmailMailService.signIn(user.id, emailAddress, password, alwaysOn)
      runInBackground(`first sync of mail account ${account.id}`, () =>
        MailSyncService.sync(account)
      )
      return { account: accountJson(account) }
    } catch (error) {
      if (error instanceof GmailSignInError) {
        return response.unprocessableEntity({ error: error.message })
      }
      if (error instanceof NotConnectedError) return response.conflict({ error: error.message })
      throw error
    }
  }
}
