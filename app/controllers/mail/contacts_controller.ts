import type { HttpContext } from '@adonisjs/core/http'
import ContactsService from '#services/mail/contacts_service'

/** Suggestions for the To, Cc and Bcc fields. */
export default class ContactsController {
  async index({ auth, request }: HttpContext) {
    const q = String(request.qs().q ?? '').slice(0, 100)
    if (!q.trim()) return { contacts: [] }
    return { contacts: await ContactsService.search(auth.getUserOrFail().id, q) }
  }
}
