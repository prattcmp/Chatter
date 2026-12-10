import type { HttpContext } from '@adonisjs/core/http'
import SmsService from '#services/sms_service'

/**
 * Optional step after signing up (and confirming the name on /start):
 * turn on 2FA, with an authenticator app or text messages. Skipping keeps
 * sign-in to emailed links, social login, or the password created when
 * turning on encryption.
 */
export default class AccountSetupController {
  async create({ inertia, auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    // Nothing left to set up.
    if (user.hasTwoFactor) {
      return response.redirect().toRoute('chats')
    }
    return inertia.render('auth/setup', {
      hasTwoFactor: user.hasTwoFactor,
      canText: SmsService.available,
    })
  }
}
