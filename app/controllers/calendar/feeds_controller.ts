import { createHash } from 'node:crypto'
import Calendar from '#models/calendar/calendar'
import Event from '#models/calendar/event'
import { toIcs } from '#shared/calendar/ical'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * A calendar's private address (/api/calendar/feeds/<token>.ics), for subscribing
 * from Google Calendar, Apple Calendar or Outlook. Anyone with the address
 * can read the calendar, so the owner can reset or turn it off.
 */
export default class FeedsController {
  async show({ params, request, response }: HttpContext) {
    const token = String(params.token).replace(/\.ics$/, '')
    const hash = createHash('sha256').update(token).digest('hex')
    const calendar = await Calendar.query()
      .where('feedTokenHash', hash)
      .whereNull('deletedAt')
      .first()
    if (!calendar) return response.notFound('Not found')
    const events = await Event.query().where('calendarId', calendar.id).whereNull('deletedAt')
    const body = toIcs(
      calendar.name,
      events.map((e) => ({
        ...e.schedule,
        title: e.title,
        description: e.description,
        location: e.location,
        url: e.url,
        busy: e.busy,
        reminders: e.reminders,
        recurringEventId: e.recurringEventId,
        originalStartsAt: e.originalStartsAt?.toUTC().toISO() ?? null,
        updatedAt: e.updatedAt.toUTC().toISO()!,
      })),
      request.host() ?? 'chatter.invalid'
    )
    return response
      .header('Content-Type', 'text/calendar; charset=utf-8')
      .header('Cache-Control', 'private, max-age=300')
      .send(body)
  }
}
