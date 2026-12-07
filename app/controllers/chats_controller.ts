import type { HttpContext } from '@adonisjs/core/http'
import DefaultUserService from '#services/default_user_service'
import { defaultPhoneCountry } from '#shared/phone'

/**
 * The chat screen. One page for every chat: which one is open is in the
 * URL's #fragment, which browsers don't send, so we never learn it.
 */
export default class ChatsController {
  async index({ inertia, request }: HttpContext) {
    // Chats are between real accounts, so they need auth enabled.
    return inertia.render('chats/show', {
      chatEnabled: !DefaultUserService.isActive(),
      // For phone numbers typed without a country code. The browser completes
      // them, so anonymous requests only ever carry whole numbers.
      phoneCountry: defaultPhoneCountry(request.header('cf-ipcountry')),
    })
  }
}
