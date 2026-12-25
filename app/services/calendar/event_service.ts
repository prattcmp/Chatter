import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import Event from '#models/calendar/event'
import type User from '#models/user'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { endRuleBefore, expand, ruleZone, shiftWall, wallOf } from '#shared/calendar/recurrence'
import { Exception } from '@adonisjs/core/exceptions'
import { sqlTime } from '#models/calendar/columns'
import AccessService from '#services/calendar/access_service'

export type Scope = 'all' | 'this' | 'following'

/** The fields of an event the app sends when it saves one. */
export interface EventFields {
  calendarId: string
  title: string
  url?: string | null
  busy?: boolean
  description?: string | null
  location?: string | null
  color?: string | null
  allDay: boolean
  startsAt: DateTime
  endsAt: DateTime
  timeZone: string
  rrule?: string | null
  exdates?: DateTime[]
  reminders?: number[]
}

const iso = (value: DateTime) => value.toUTC().toISO()!

const zoneOf = ruleZone

export default class EventService {
  /** One of the account's events that hasn't been deleted, or a 404. */
  static async find(
    user: User,
    id: string,
    trx?: TransactionClientContract,
    need: 'view' | 'edit' = 'edit'
  ) {
    const event = await Event.query({ client: trx })
      .whereIn('calendarId', await AccessService.ids(user, 'view', trx))
      .where('id', id)
      .whereNull('deletedAt')
      .first()
    if (!event) throw new Exception('Event not found', { status: 404, code: 'E_NOT_FOUND' })
    if (need === 'edit') await AccessService.calendar(user, event.calendarId, 'edit', trx)
    return event
  }

  static assertTimes(fields: Pick<EventFields, 'startsAt' | 'endsAt' | 'allDay'>) {
    if (fields.endsAt < fields.startsAt) {
      throw new Exception('An event cannot end before it starts', {
        status: 422,
        code: 'E_INVALID_TIMES',
      })
    }
    if (fields.allDay) {
      const midnight = (d: DateTime) => d.toUTC().startOf('day').equals(d.toUTC())
      if (
        !midnight(fields.startsAt) ||
        !midnight(fields.endsAt) ||
        +fields.endsAt === +fields.startsAt
      ) {
        throw new Exception('All-day events start and end at UTC midnight', {
          status: 422,
          code: 'E_INVALID_TIMES',
        })
      }
    }
  }

  static apply(event: Event, fields: EventFields) {
    event.merge({
      calendarId: fields.calendarId,
      title: fields.title,
      description: fields.description ?? null,
      location: fields.location ?? null,
      color: fields.color ?? null,
      url: fields.url ?? null,
      busy: fields.busy ?? true,
      allDay: fields.allDay,
      startsAt: fields.startsAt,
      endsAt: fields.endsAt,
      timeZone: fields.timeZone,
      rrule: fields.rrule ?? null,
      reminders: fields.reminders ?? [],
    })
    if (fields.exdates) event.exdates = fields.exdates.map(iso)
  }

  /** Events (series included) with any occurrence in [from, to). */
  static inRange(calendarIds: string[], from: DateTime, to: DateTime) {
    return Event.query()
      .whereIn('calendarId', calendarIds)
      .whereNull('deletedAt')
      .where('startsAt', '<', sqlTime(to))
      .where((q) => q.whereNull('seriesEndsAt').orWhere('seriesEndsAt', '>=', sqlTime(from)))
  }

  /** Checks that `occurrence` really is an occurrence of the series. */
  static assertOccurrence(event: Event, occurrence: DateTime) {
    const ms = occurrence.toMillis()
    if (+event.startsAt === ms) return
    const found = expand(event.schedule, ms, ms + 1).some((o) => o.start === ms)
    if (!found) {
      throw new Exception('That occurrence is not part of the series', {
        status: 422,
        code: 'E_NOT_AN_OCCURRENCE',
      })
    }
  }

  /**
   * Saves changes to an event. For a series, `scope` says which occurrences
   * change, counted from `occurrence` (the one that was opened):
   *
   * - all: the whole series. Times given for the occurrence move every one.
   * - this: only that occurrence, which becomes an event of its own (newId).
   * - following: that one and the rest, split off as a new series (newId).
   */
  static async update(
    user: User,
    id: string,
    fields: EventFields,
    options: { scope?: Scope; occurrence?: DateTime; newId?: string }
  ) {
    this.assertTimes(fields)
    return db.transaction(async (trx) => {
      const event = await this.find(user, id, trx)
      const scope = event.rrule ? (options.scope ?? 'all') : 'all'
      const occurrence = options.occurrence ?? event.startsAt
      if (event.rrule) this.assertOccurrence(event, occurrence)
      const changed: Event[] = []

      if (scope === 'this' || (scope === 'following' && +occurrence !== +event.startsAt)) {
        if (!options.newId) {
          throw new Exception('newId is needed to split an occurrence off', {
            status: 422,
            code: 'E_NEW_ID_REQUIRED',
          })
        }
        const existing = await Event.find(options.newId, { client: trx })
        if (existing) {
          // A retry of a split that already happened: update what it made.
          if (existing.userId !== event.userId) {
            throw new Exception('Event not found', { status: 404, code: 'E_NOT_FOUND' })
          }
          this.apply(existing, { ...fields, rrule: scope === 'this' ? null : fields.rrule })
          await existing.useTransaction(trx).save()
          return { events: [existing, event], deleted: [] as string[] }
        }
      }

      if (scope === 'this') {
        event.exdates = [...new Set([...event.exdates, iso(occurrence)])]
        await event.useTransaction(trx).save()
        const single = new Event()
        single.merge({
          id: options.newId!,
          userId: event.userId,
          recurringEventId: event.id,
          originalStartsAt: occurrence,
          exdates: [],
        })
        this.apply(single, { ...fields, rrule: null, exdates: [] })
        await single.useTransaction(trx).save()
        return { events: [single, event], deleted: [] as string[] }
      }

      if (scope === 'following' && +occurrence !== +event.startsAt) {
        const zone = zoneOf(event)
        const deleted = await this.dropExceptions(event, occurrence, trx)
        const laterExdates = event.exdates.filter((d) => Date.parse(d) >= occurrence.toMillis())
        event.rrule = endRuleBefore(event.rrule!, wallOf(occurrence, zone))
        event.exdates = event.exdates.filter((d) => Date.parse(d) < occurrence.toMillis())
        await event.useTransaction(trx).save()
        changed.push(event)

        const series = new Event()
        series.merge({
          id: options.newId!,
          userId: event.userId,
          recurringEventId: null,
          originalStartsAt: null,
        })
        this.apply(series, {
          ...fields,
          exdates: laterExdates.map((d) =>
            shiftWall(
              DateTime.fromISO(d, { zone: 'utc' }),
              occurrence,
              fields.startsAt,
              zoneOf(fields)
            )
          ),
        })
        await series.useTransaction(trx).save()
        changed.unshift(series)
        return { events: changed, deleted }
      }

      // The whole event or series. For a series, times given for one
      // occurrence move the first one (and the skipped ones) by as much.
      if (event.rrule && +occurrence !== +event.startsAt) {
        const startsAt = shiftWall(event.startsAt, occurrence, fields.startsAt, zoneOf(fields))
        const duration = fields.endsAt.diff(fields.startsAt)
        const exdates = event.exdates.map((d) =>
          shiftWall(
            DateTime.fromISO(d, { zone: 'utc' }),
            occurrence,
            fields.startsAt,
            zoneOf(fields)
          )
        )
        this.apply(event, { ...fields, startsAt, endsAt: startsAt.plus(duration), exdates })
      } else {
        const moved = +fields.startsAt !== +event.startsAt
        const exdates =
          event.rrule && moved && !fields.exdates
            ? event.exdates.map((d) =>
                shiftWall(
                  DateTime.fromISO(d, { zone: 'utc' }),
                  event.startsAt,
                  fields.startsAt,
                  zoneOf(fields)
                )
              )
            : fields.exdates
        this.apply(event, { ...fields, exdates })
      }
      if (!event.rrule) event.exdates = []
      await event.useTransaction(trx).save()
      return { events: [event], deleted: [] as string[] }
    })
  }

  /** Deletes an event, or some occurrences of a series (see update for scopes). */
  static async remove(user: User, id: string, options: { scope?: Scope; occurrence?: DateTime }) {
    return db.transaction(async (trx) => {
      const event = await this.find(user, id, trx)
      const scope = event.rrule ? (options.scope ?? 'all') : 'all'
      const occurrence = options.occurrence ?? event.startsAt
      if (event.rrule) this.assertOccurrence(event, occurrence)

      if (scope === 'this' && +occurrence !== +event.startsAt) {
        event.exdates = [...new Set([...event.exdates, iso(occurrence)])]
        await event.useTransaction(trx).save()
        return { events: [event], deleted: [] as string[] }
      }

      if (scope === 'this' || scope === 'following') {
        if (+occurrence === +event.startsAt) {
          if (scope === 'this') {
            // Skipping the first occurrence: same as skipping any other one.
            event.exdates = [...new Set([...event.exdates, iso(occurrence)])]
            await event.useTransaction(trx).save()
            return { events: [event], deleted: [] as string[] }
          }
        } else {
          const zone = zoneOf(event)
          const deleted = await this.dropExceptions(event, occurrence, trx)
          event.rrule = endRuleBefore(event.rrule!, wallOf(occurrence, zone))
          event.exdates = event.exdates.filter((d) => Date.parse(d) < occurrence.toMillis())
          await event.useTransaction(trx).save()
          return { events: [event], deleted }
        }
      }

      // The whole event or series, with occurrences changed on their own.
      const now = DateTime.utc()
      const deleted = [event.id]
      event.deletedAt = now
      await event.useTransaction(trx).save()
      deleted.push(...(await this.dropExceptions(event, null, trx)))

      // An occurrence changed on its own: its series keeps it skipped.
      return { events: [] as Event[], deleted }
    })
  }

  /** Deletes a series' separately edited occurrences (from `from` on, or all). */
  private static async dropExceptions(
    series: Event,
    from: DateTime | null,
    trx: TransactionClientContract
  ) {
    const query = Event.query({ client: trx })
      .where('recurringEventId', series.id)
      .whereNull('deletedAt')
    if (from) query.where('originalStartsAt', '>=', sqlTime(from))
    const exceptions = await query
    const now = DateTime.utc()
    for (const exception of exceptions) {
      exception.deletedAt = now
      await exception.useTransaction(trx).save()
    }
    return exceptions.map((e) => e.id)
  }
}
