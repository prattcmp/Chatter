import type { HttpContext } from '@adonisjs/core/http'
import type { MessageRequests } from '#shared/chat/client'
import { messageRequestsValidator } from '#validators/user'

/**
 * Settings → Messages. Disappearing messages and the allowlist live in the
 * encrypted vault; only who may send chat requests is kept here.
 */
export default class MessagesController {
  async show({ inertia, auth }: HttpContext) {
    return inertia.render('settings/messages', {
      messageRequests: auth.getUserOrFail().messageRequests as MessageRequests,
    })
  }

  async updateRequests({ request, response, auth, session }: HttpContext) {
    const { messageRequests } = await request.validateUsing(messageRequestsValidator)
    const user = auth.getUserOrFail()
    user.messageRequests = messageRequests
    await user.save()
    session.flash('success', 'Saved.')
    return response.redirect().toRoute('messages.show')
  }
}
