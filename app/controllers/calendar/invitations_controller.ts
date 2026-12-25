import type { HttpContext } from '@adonisjs/core/http'
import InvitationService from '#services/calendar/invitation_service'

/** Saying yes or no to a calendar someone shared with your email address. */
export default class InvitationsController {
  async accept({ auth, params, response }: HttpContext) {
    const found = await InvitationService.accept(auth.getUserOrFail(), Number(params.id))
    return found ? response.noContent() : this.gone(response)
  }

  async decline({ auth, params, response }: HttpContext) {
    const found = await InvitationService.decline(auth.getUserOrFail(), Number(params.id))
    return found ? response.noContent() : this.gone(response)
  }

  private gone(response: HttpContext['response']) {
    return response.notFound({ error: 'That calendar is no longer shared with you.' })
  }
}
