import type { HttpContext } from '@adonisjs/core/http'
import { mailState } from '#services/mail/mailbox_view'

/**
 * What the Email tab starts with: your accounts, which kinds of account
 * this server can add, and whether rules can ask a local AI model.
 */
export default class StateController {
  show({ auth }: HttpContext) {
    return mailState(auth.getUserOrFail().id)
  }
}
