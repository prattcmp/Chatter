import { randomUUID } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import type Calendar from '#models/calendar/calendar'
import Event from '#models/calendar/event'
import type { IcsEvent } from '#shared/calendar/ical'
import { REFRESH_AFTER_MINUTES, subscriptionEvents } from '#shared/calendar/subscription'
import { FetchError, fetchCalendarText } from '#services/calendar/fetch_calendar'

export { REFRESH_AFTER_MINUTES }

const utc = (iso: string) => DateTime.fromISO(iso, { zone: 'utc' }).toISO()

/** The columns an event from a link sets, to tell whether it changed. */
function fields(e: IcsEvent) {
  return {
    title: e.title,
    description: e.description,
    location: e.location,
    url: e.url,
    busy: e.busy,
    allDay: e.allDay,
    startsAt: utc(e.startsAt),
    endsAt: utc(e.endsAt),
    timeZone: e.timeZone,
    rrule: e.rrule,
    exdates: e.exdates,
    originalStartsAt: e.originalStartsAt ? utc(e.originalStartsAt) : null,
  }
}

function fieldsOf(e: Event) {
  return {
    title: e.title,
    description: e.description,
    location: e.location,
    url: e.url,
    busy: e.busy,
    allDay: e.allDay,
    startsAt: e.startsAt.toUTC().toISO(),
    endsAt: e.endsAt.toUTC().toISO(),
    timeZone: e.timeZone,
    rrule: e.rrule,
    exdates: e.exdates,
    originalStartsAt: e.originalStartsAt?.toUTC().toISO() ?? null,
  }
}

const running = new Map<string, Promise<Calendar>>()

/**
 * Calendars that follow someone else's .ics link: the link
 * is read on the server, its events are saved as read-only events of the
 * calendar, and everyone who can see the calendar gets them through /sync.
 */
export default class SubscriptionService {
  /** Swapped out in tests. */
  static fetchText = (link: string) =>
    fetchCalendarText(link, {
      allowPrivate: env.get('CALENDAR_PRIVATE_LINKS', false),
    })

  static isStale(calendar: Calendar) {
    return (
      !!calendar.sourceUrl &&
      !calendar.deletedAt &&
      (!calendar.fetchedAt ||
        calendar.fetchedAt < DateTime.utc().minus({ minutes: REFRESH_AFTER_MINUTES }))
    )
  }

  /** Reads the link again (one refresh per calendar at a time). */
  static refresh(calendar: Calendar) {
    const pending = running.get(calendar.id)
    if (pending) return pending
    const work = this.run(calendar).finally(() => running.delete(calendar.id))
    running.set(calendar.id, work)
    return work
  }

  /** Starts refreshing stale ones without waiting (for /sync). */
  static refreshStale(calendars: Calendar[]) {
    for (const calendar of calendars) {
      if (this.isStale(calendar)) {
        this.refresh(calendar).catch(() => undefined)
      }
    }
  }

  private static async run(calendar: Calendar) {
    let text: string
    try {
      text = await this.fetchText(calendar.sourceUrl!)
    } catch (error) {
      calendar.fetchError = (
        error instanceof FetchError ? error.message : 'Couldn’t read that calendar link.'
      ).slice(0, 300)
      calendar.fetchedAt = DateTime.utc()
      await calendar.save()
      return calendar
    }
    await this.apply(calendar, text)
    return calendar
  }

  /** Makes the calendar's events match the link's. */
  static async apply(calendar: Calendar, text: string) {
    const now = DateTime.utc()
    const parsed = await subscriptionEvents(calendar.id, text, () => randomUUID(), now)
    const wanted = parsed.events

    await db.transaction(async (trx) => {
      const existing = await Event.query({ client: trx }).where('calendarId', calendar.id)
      const byId = new Map(existing.map((e) => [e.id, e]))
      const keep = new Set<string>()
      for (const e of wanted) {
        keep.add(e.id)
        const found = byId.get(e.id)
        if (
          found &&
          !found.deletedAt &&
          JSON.stringify(fieldsOf(found)) === JSON.stringify(fields(e)) &&
          found.recurringEventId === e.recurringEventId
        ) {
          continue
        }
        const event = found ?? new Event()
        event.merge({
          id: e.id,
          userId: calendar.userId,
          calendarId: calendar.id,
          uid: (e.uid ?? '').slice(0, 500) || null,
          title: e.title,
          description: e.description,
          location: e.location,
          url: e.url,
          color: null,
          busy: e.busy,
          allDay: e.allDay,
          startsAt: DateTime.fromISO(e.startsAt, { zone: 'utc' }),
          endsAt: DateTime.fromISO(e.endsAt, { zone: 'utc' }),
          timeZone: e.timeZone,
          rrule: e.rrule,
          exdates: e.exdates,
          recurringEventId: e.recurringEventId,
          originalStartsAt: e.originalStartsAt
            ? DateTime.fromISO(e.originalStartsAt, { zone: 'utc' })
            : null,
          // Alarms for a subscribed calendar come from its alarm settings,
          // not from alarms someone else put in the feed.
          reminders: [],
          deletedAt: null,
        })
        await event.useTransaction(trx).save()
      }
      for (const old of existing) {
        if (!old.deletedAt && !keep.has(old.id)) {
          old.deletedAt = now
          await old.useTransaction(trx).save()
        }
      }
      calendar.fetchedAt = now
      calendar.fetchError = null
      await calendar.useTransaction(trx).save()
    })
    return { count: wanted.length, skipped: parsed.skipped, name: parsed.name }
  }
}
