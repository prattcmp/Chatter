import { randomUUID } from 'node:crypto'
import type User from '#models/user'
import AccessService from '#services/calendar/access_service'
import Event from '#models/calendar/event'
import EventService from '#services/calendar/event_service'
import EventTransformer from '#transformers/calendar/event_transformer'
import { expand } from '#shared/calendar/recurrence'
import {
  createEventValidator,
  deleteEventValidator,
  rangeValidator,
  searchValidator,
  updateEventValidator,
  importEventsValidator,
} from '#validators/calendar/event'
import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'
import { Exception } from '@adonisjs/core/exceptions'

const MAX_RANGE_DAYS = 400

/** The calendar an event goes in: one the account may add events to. */
async function writableCalendar(user: User, calendarId: string) {
  try {
    const access = await AccessService.calendar(user, calendarId, 'edit')
    return access.calendar
  } catch (error) {
    if ((error as Exception).status === 404) {
      throw new Exception('That calendar does not exist', { status: 422, code: 'E_NO_CALENDAR' })
    }
    throw error
  }
}

export default class EventsController {
  /**
   * Events with an occurrence in [from, to). With expand=true, each
   * occurrence is listed too (start, end and the event it belongs to).
   */
  async index({ auth, request, serialize }: HttpContext) {
    const user = auth.getUserOrFail()
    const {
      from,
      to,
      expand: wantOccurrences,
    } = await request.validateUsing(rangeValidator, {
      data: request.qs(),
    })
    if (to <= from || to.diff(from, 'days').days > MAX_RANGE_DAYS) {
      throw new Exception(`Ask for up to ${MAX_RANGE_DAYS} days at a time`, {
        status: 422,
        code: 'E_RANGE',
      })
    }
    const ids = await AccessService.ids(user)
    const events = await EventService.inRange(ids, from, to).orderBy('startsAt')
    const occurrences = wantOccurrences
      ? events
          .flatMap((event) => expand(event.schedule, from.toMillis(), to.toMillis()))
          .sort((a, b) => a.start - b.start)
          .map((o) => ({
            eventId: o.eventId,
            startsAt: new Date(o.start).toISOString(),
            endsAt: new Date(o.end).toISOString(),
            occurrenceStart: o.occurrenceStart,
          }))
      : undefined
    return {
      ...(await serialize(EventTransformer.transform(events))),
      ...(occurrences ? { occurrences } : {}),
    }
  }

  async show({ auth, params, serialize }: HttpContext) {
    const event = await EventService.find(auth.getUserOrFail(), params.id, undefined, 'view')
    return serialize(EventTransformer.transform(event))
  }

  async store({ auth, request, response, serialize }: HttpContext) {
    const user = auth.getUserOrFail()
    const data = await request.validateUsing(createEventValidator)
    EventService.assertTimes(data)
    const calendar = await writableCalendar(user, data.calendarId)

    if (data.id) {
      const existing = await Event.find(data.id)
      const visible = existing ? await AccessService.ids(user) : []
      if (existing && visible.includes(existing.calendarId)) {
        return serialize(EventTransformer.transform(existing))
      }
      if (existing) throw new Exception('That id is taken', { status: 409, code: 'E_CONFLICT' })
    }

    const event = new Event()
    event.merge({
      id: data.id ?? randomUUID(),
      userId: calendar.userId,
      recurringEventId: data.recurringEventId ?? null,
      originalStartsAt: data.originalStartsAt?.isValid ? data.originalStartsAt : null,
      exdates: [],
    })
    EventService.apply(event, data)
    if (!event.rrule) event.exdates = []
    await event.save()
    response.status(201)
    return serialize(EventTransformer.transform(event))
  }

  /**
   * Saves an event. For a repeating one, `scope` and `occurrence` say which
   * occurrences change (see EventService.update). The reply lists every
   * event the change made or touched, and ids it deleted.
   */
  async update({ auth, params, request, serialize }: HttpContext) {
    const user = auth.getUserOrFail()
    const { scope, occurrence, newId, ...fields } =
      await request.validateUsing(updateEventValidator)
    await writableCalendar(user, fields.calendarId)
    const result = await EventService.update(user, params.id, fields, { scope, occurrence, newId })
    return {
      ...(await serialize(EventTransformer.transform(result.events))),
      deleted: result.deleted,
    }
  }

  async destroy({ auth, params, request, serialize }: HttpContext) {
    const user = auth.getUserOrFail()
    const options = await request.validateUsing(deleteEventValidator, { data: request.qs() })
    const result = await EventService.remove(user, params.id, options)
    return {
      ...(await serialize(EventTransformer.transform(result.events))),
      deleted: result.deleted,
    }
  }

  /**
   * Adds many events at once (an .ics file imported in the app). Ids come
   * from the app, so a retried import adds nothing twice.
   */
  async import({ auth, request, serialize }: HttpContext) {
    const user = auth.getUserOrFail()
    const { calendarId, events } = await request.validateUsing(importEventsValidator)
    const calendar = await writableCalendar(user, calendarId)
    const found = await Event.query().whereIn(
      'id',
      events.map((e) => e.id)
    )
    const existing = new Set(found.map((e) => e.id))
    const created = await db.transaction(async (trx) => {
      const saved: Event[] = []
      for (const data of events) {
        if (existing.has(data.id)) continue
        EventService.assertTimes(data)
        const event = new Event()
        event.merge({
          id: data.id,
          userId: calendar.userId,
          recurringEventId: data.recurringEventId ?? null,
          originalStartsAt: data.originalStartsAt?.isValid ? data.originalStartsAt : null,
          exdates: [],
        })
        EventService.apply(event, { ...data, calendarId: calendar.id })
        if (!event.rrule) event.exdates = []
        await event.useTransaction(trx).save()
        saved.push(event)
      }
      return saved
    })
    return serialize(EventTransformer.transform(created))
  }

  /** Events whose title, place or notes contain the words, newest first. */
  async search({ auth, request, serialize }: HttpContext) {
    const user = auth.getUserOrFail()
    const { q, limit } = await request.validateUsing(searchValidator, { data: request.qs() })
    const words = q.split(/\s+/).filter(Boolean).slice(0, 8)
    const query = Event.query()
      .whereIn('calendarId', await AccessService.ids(user))
      .whereNull('deletedAt')
    for (const word of words) {
      const like = `%${word.replace(/[!%_]/g, (c) => `!${c}`)}%`
      query.where((group) =>
        group
          .whereRaw("title LIKE ? ESCAPE '!'", [like])
          .orWhereRaw("location LIKE ? ESCAPE '!'", [like])
          .orWhereRaw("description LIKE ? ESCAPE '!'", [like])
      )
    }
    const events = await query.orderBy('startsAt', 'desc').limit(limit ?? 50)
    return serialize(EventTransformer.transform(events))
  }
}
