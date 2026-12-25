import type { HttpContext } from '@adonisjs/core/http'
import CalendarService from '#services/calendar/calendar_service'
import SettingsTransformer from '#transformers/calendar/settings_transformer'
import { updateSettingsValidator } from '#validators/calendar/calendar'

/** Time zone, first day of the week, and what a new event starts with. */
export default class SettingsController {
  async update({ auth, request, serialize }: HttpContext) {
    const user = auth.getUserOrFail()
    const changes = await request.validateUsing(updateSettingsValidator)
    const settings = await CalendarService.open(user)
    await settings.merge(changes).save()
    return serialize(SettingsTransformer.transform({ user, settings }))
  }
}
