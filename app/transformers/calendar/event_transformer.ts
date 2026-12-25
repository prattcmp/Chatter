import type Event from '#models/calendar/event'
import { BaseTransformer } from '@adonisjs/core/transformers'

export default class EventTransformer extends BaseTransformer<Event> {
  toObject() {
    const e = this.resource
    return {
      id: e.id,
      calendarId: e.calendarId,
      title: e.title,
      description: e.description,
      location: e.location,
      color: e.color,
      url: e.url,
      busy: e.busy,
      allDay: e.allDay,
      startsAt: e.startsAt.toUTC().toISO()!,
      endsAt: e.endsAt.toUTC().toISO()!,
      timeZone: e.timeZone,
      rrule: e.rrule,
      exdates: e.exdates,
      recurringEventId: e.recurringEventId,
      originalStartsAt: e.originalStartsAt?.toUTC().toISO() ?? null,
      reminders: e.reminders,
      createdAt: e.createdAt.toUTC().toISO()!,
      updatedAt: e.updatedAt.toUTC().toISO()!,
      deletedAt: e.deletedAt?.toUTC().toISO() ?? null,
    }
  }
}
