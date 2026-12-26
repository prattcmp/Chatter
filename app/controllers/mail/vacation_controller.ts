import type { HttpContext } from '@adonisjs/core/http'
import { DateTime } from 'luxon'
import MailSettings from '#models/mail/mail_settings'
import CourierService from '#services/mail/courier_service'
import { vacationValidator } from '#validators/mail/message'

function vacationJson(settings: MailSettings) {
  return {
    enabled: settings.vacationEnabled,
    startsAt: settings.vacationStartsAt?.toISO() ?? null,
    endsAt: settings.vacationEndsAt?.toISO() ?? null,
    subject: settings.vacationSubject ?? '',
    body: settings.vacationBody ?? '',
    contactsOnly: settings.vacationContactsOnly,
  }
}

/** The vacation auto-reply's settings (app/services/vacation_service.ts). */
export default class VacationController {
  async show({ auth }: HttpContext) {
    return { vacation: vacationJson(await MailSettings.for(auth.getUserOrFail().id)) }
  }

  async update({ auth, request, response }: HttpContext) {
    const settings = await MailSettings.for(auth.getUserOrFail().id)
    const input = await request.validateUsing(vacationValidator)
    const time = (value: string | null | undefined) => {
      if (!value) return null
      const at = DateTime.fromISO(value)
      return at.isValid ? at : undefined
    }
    const startsAt = time(input.startsAt)
    const endsAt = time(input.endsAt)
    if (startsAt === undefined || endsAt === undefined) {
      return response.unprocessableEntity({
        errors: [{ field: 'startsAt', message: 'Check the dates.' }],
      })
    }
    if (startsAt && endsAt && endsAt <= startsAt) {
      return response.unprocessableEntity({
        errors: [{ field: 'endsAt', message: 'The end has to be after the start.' }],
      })
    }
    if (input.enabled && !input.body?.trim()) {
      return response.unprocessableEntity({
        errors: [{ field: 'body', message: 'Write the message people get back.' }],
      })
    }
    settings.merge({
      vacationEnabled: input.enabled,
      // Turned on with no start: from now (mail already here isn't answered).
      vacationStartsAt: startsAt ?? (input.enabled ? DateTime.now() : null),
      vacationEndsAt: endsAt,
      vacationSubject: input.subject?.trim() || null,
      vacationBody: input.body ?? null,
      vacationContactsOnly: input.contactsOnly ?? false,
    })
    await settings.save()
    // Private mailboxes that are Always on just for this. Without a last day,
    // the one they agreed to stands.
    const over = !settings.vacationEnabled ? DateTime.now() : settings.vacationEndsAt
    if (over) await CourierService.vacationEnds(settings.userId, over)
    return { vacation: vacationJson(settings) }
  }
}
