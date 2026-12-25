/**
 * What saving or deleting does to the events kept on this device, the same
 * way the server does it (app/services/event_service.ts), so changes show
 * at once and work offline. The server's reply replaces this guess.
 */
import { DateTime } from 'luxon'
import { endRuleBefore, ruleZone, shiftWall, wallOf } from '@shared/calendar/recurrence'
import type { CalEvent, EventFields, Scope } from '~/calendar/lib/types'

export interface Outcome {
  upserts: CalEvent[]
  deleted: string[]
}

const utc = (iso: string) => DateTime.fromISO(iso, { zone: 'utc' })
const iso = (value: DateTime) => value.toUTC().toISO()!
const same = (a: string, b: string) => Date.parse(a) === Date.parse(b)

function stamp(event: CalEvent): CalEvent {
  return { ...event, updatedAt: new Date().toISOString() }
}

function exceptionsOf(events: Record<string, CalEvent>, seriesId: string, from: string | null) {
  return Object.values(events).filter(
    (e) =>
      e.recurringEventId === seriesId &&
      !e.deletedAt &&
      (!from || (e.originalStartsAt && Date.parse(e.originalStartsAt) >= Date.parse(from)))
  )
}

export function newEvent(id: string, fields: EventFields, extra: Partial<CalEvent> = {}): CalEvent {
  const now = new Date().toISOString()
  return {
    id,
    exdates: [],
    recurringEventId: null,
    originalStartsAt: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    ...fields,
    ...extra,
  }
}

export function updateLocal(
  events: Record<string, CalEvent>,
  id: string,
  fields: EventFields,
  options: { scope: Scope; occurrence: string; newId: string }
): Outcome {
  const event = events[id]
  if (!event) return { upserts: [], deleted: [] }
  const scope = event.rrule ? options.scope : 'all'
  const occurrence = options.occurrence

  if (scope === 'this') {
    const master = stamp({ ...event, exdates: [...new Set([...event.exdates, occurrence])] })
    const single = newEvent(
      options.newId,
      { ...fields, rrule: null },
      {
        recurringEventId: event.id,
        originalStartsAt: occurrence,
      }
    )
    return { upserts: [single, master], deleted: [] }
  }

  if (scope === 'following' && !same(occurrence, event.startsAt)) {
    const zone = ruleZone(event)
    const dropped = exceptionsOf(events, event.id, occurrence).map((e) => e.id)
    const at = Date.parse(occurrence)
    const master = stamp({
      ...event,
      rrule: endRuleBefore(event.rrule!, wallOf(utc(occurrence), zone)),
      exdates: event.exdates.filter((d) => Date.parse(d) < at),
    })
    const series = newEvent(options.newId, fields, {
      exdates: event.exdates
        .filter((d) => Date.parse(d) >= at)
        .map((d) =>
          iso(shiftWall(utc(d), utc(occurrence), utc(fields.startsAt), ruleZone(fields)))
        ),
    })
    return { upserts: [series, master], deleted: dropped }
  }

  if (event.rrule && !same(occurrence, event.startsAt)) {
    const zone = ruleZone(fields)
    const startsAt = shiftWall(utc(event.startsAt), utc(occurrence), utc(fields.startsAt), zone)
    const duration = utc(fields.endsAt).diff(utc(fields.startsAt))
    return {
      upserts: [
        stamp({
          ...event,
          ...fields,
          startsAt: iso(startsAt),
          endsAt: iso(startsAt.plus(duration)),
          exdates: fields.rrule
            ? event.exdates.map((d) =>
                iso(shiftWall(utc(d), utc(occurrence), utc(fields.startsAt), zone))
              )
            : [],
        }),
      ],
      deleted: [],
    }
  }

  const moved = !same(fields.startsAt, event.startsAt)
  const exdates = !fields.rrule
    ? []
    : moved
      ? event.exdates.map((d) =>
          iso(shiftWall(utc(d), utc(event.startsAt), utc(fields.startsAt), ruleZone(fields)))
        )
      : event.exdates
  return { upserts: [stamp({ ...event, ...fields, exdates })], deleted: [] }
}

export function deleteLocal(
  events: Record<string, CalEvent>,
  id: string,
  options: { scope: Scope; occurrence: string }
): Outcome {
  const event = events[id]
  if (!event) return { upserts: [], deleted: [] }
  const scope = event.rrule ? options.scope : 'all'
  const occurrence = options.occurrence

  if (scope === 'this') {
    return {
      upserts: [stamp({ ...event, exdates: [...new Set([...event.exdates, occurrence])] })],
      deleted: [],
    }
  }
  if (scope === 'following' && !same(occurrence, event.startsAt)) {
    const zone = ruleZone(event)
    const at = Date.parse(occurrence)
    return {
      upserts: [
        stamp({
          ...event,
          rrule: endRuleBefore(event.rrule!, wallOf(utc(occurrence), zone)),
          exdates: event.exdates.filter((d) => Date.parse(d) < at),
        }),
      ],
      deleted: exceptionsOf(events, event.id, occurrence).map((e) => e.id),
    }
  }
  return {
    upserts: [],
    deleted: [event.id, ...exceptionsOf(events, event.id, null).map((e) => e.id)],
  }
}
