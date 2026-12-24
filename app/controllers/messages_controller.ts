import type { HttpContext } from '@adonisjs/core/http'
import type { MessageRequests } from '#shared/chat/client'
import UsernameService from '#services/username_service'
import { messageRequestsValidator, usernameValidator } from '#validators/user'

/**
 * Settings → Messages. Disappearing messages and the allowlist live in the
 * encrypted vault; who may send chat requests and the optional username are
 * kept here.
 */
export default class MessagesController {
  async show({ auth }: HttpContext) {
    const user = auth.getUserOrFail()
    return {
      messageRequests: user.messageRequests as MessageRequests,
      username: user.username,
    }
  }

  async updateRequests({ request, response, auth, session }: HttpContext) {
    const { messageRequests } = await request.validateUsing(messageRequestsValidator)
    const user = auth.getUserOrFail()
    user.messageRequests = messageRequests
    await user.save()
    session.flash('success', 'Saved.')
    return response.redirect().toRoute('messages.show')
  }

  /**
   * Sets or changes the username people can start a chat with. Never a way
   * to sign in, so it isn't a security change and needs no confirming.
   */
  async updateUsername({ request, response, auth, session }: HttpContext) {
    const { username } = await request.validateUsing(usernameValidator)
    const outcome = await UsernameService.claim(auth.getUserOrFail(), username)
    if (!outcome.ok) {
      session.flashInputErrors({ username: outcome.error })
      return response.redirect().toRoute('messages.show')
    }
    session.flash('success', `Your username is @${outcome.username}.`)
    return response.redirect().toRoute('messages.show')
  }

  async removeUsername({ response, auth, session }: HttpContext) {
    await UsernameService.remove(auth.getUserOrFail())
    session.flash('success', 'Username removed.')
    return response.redirect().toRoute('messages.show')
  }
}
