/**
 * Recurring events, shared by the server (range queries) and the app (what
 * to draw). A series is stored as its first occurrence plus an RRULE body
 * (RFC 5545, without DTSTART), e.g. "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE".
 *
 * Rules repeat on the wall clock of the event's time zone, so a 9:00 meeting
 * stays at 9:00 across daylight saving changes. To do that, rrule expands
 * "floating" times (the wall clock written as if it were UTC) and each one is
 * placed back in the zone afterwards. All-day events are floating already:
 * they are stored at UTC midnight and keep their date everywhere.
 */
import * as rrulePkg from 'rrule'
import { DateTime } from 'luxon'

// rrule ships ESM for bundlers and a UMD build for Node; take whichever loaded.
const lib = (
  (rrulePkg as any).RRule ? rrulePkg : Reflect.get(rrulePkg, 'default')
) as typeof rrulePkg
const { RRule } = lib

export type Weekday = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU'
export const WEEKDAYS: Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']

/** The parts of an event that decide when it happens. */
export interface Schedulable {
  id: string
  startsAt: string // ISO, UTC
  endsAt: string // ISO, UTC (exclusive)
  allDay: boolean
  timeZone: string
  rrule: string | null
  exdates: string[] // ISO starts of skipped occurrences
}

export interface Occurrence {
  eventId: string
  /** Where this occurrence starts and ends (ms since epoch). */
  start: number
  end: number
  /** The occurrence's start as the series knows it, to skip or detach it. */
  occurrenceStart: string
  recurring: boolean
}

const DAY_MS = 86_400_000
/** Far enough that no clock in the world is further from UTC. */
const ZONE_SLACK_MS = 2 * DAY_MS
/** Never expand more than this many occurrences of one series in a range. */
const MAX_OCCURRENCES = 5000

function zoneOf(event: Pick<Schedulable, 'allDay' | 'timeZone'>) {
  return event.allDay ? 'utc' : event.timeZone || 'utc'
}

/** The wall clock of an instant in a zone, written as a UTC Date. */
function toFloating(ms: number, zone: string): Date {
  const wall = DateTime.fromMillis(ms, { zone })
  return new Date(
    Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second)
  )
}

/** Back from a floating time to the instant it is in the zone. */
function fromFloating(date: Date, zone: string): number {
  return DateTime.fromObject(
    {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      second: date.getUTCSeconds(),
    },
    { zone }
  ).toMillis()
}

/** Checks a rule body; returns an error message, or null when it is usable. */
export function validateRrule(rule: string): string | null {
  try {
    const options = RRule.parseString(rule.replace(/^RRULE:/, ''))
    if (options.freq === undefined) return 'The rule needs a FREQ'
    if ('dtstart' in options && options.dtstart) return 'Leave DTSTART out of the rule'
    new RRule({ ...options, dtstart: new Date(0) })
    return null
  } catch {
    return 'The repeat rule could not be read'
  }
}

function ruleFor(event: Schedulable) {
  const zone = zoneOf(event)
  const options = RRule.parseString(event.rrule!.replace(/^RRULE:/, ''))
  return new RRule({ ...options, dtstart: toFloating(Date.parse(event.startsAt), zone) })
}

/**
 * Every occurrence of an event that overlaps [from, to), in order. A
 * one-off event gives itself if it overlaps.
 */
export function expand(event: Schedulable, from: number, to: number): Occurrence[] {
  const start = Date.parse(event.startsAt)
  const duration = Math.max(0, Date.parse(event.endsAt) - start)
  const overlaps = (s: number) => s < to && (s + duration > from || (duration === 0 && s >= from))

  if (!event.rrule) {
    return overlaps(start)
      ? [
          {
            eventId: event.id,
            start,
            end: start + duration,
            occurrenceStart: event.startsAt,
            recurring: false,
          },
        ]
      : []
  }

  const zone = zoneOf(event)
  const skipped = new Set(event.exdates.map((d) => Date.parse(d)))
  const rule = ruleFor(event)
  const result: Occurrence[] = []
  const floatingFrom = new Date(from - duration - ZONE_SLACK_MS)
  const floatingTo = new Date(to + ZONE_SLACK_MS)
  rule.between(floatingFrom, floatingTo, true, (date) => {
    const s = fromFloating(date, zone)
    if (overlaps(s) && !skipped.has(s)) {
      result.push({
        eventId: event.id,
        start: s,
        end: s + duration,
        occurrenceStart: new Date(s).toISOString(),
        recurring: true,
      })
    }
    return result.length < MAX_OCCURRENCES
  })
  return result
}

/**
 * When the last occurrence ends, for range queries: null when the series
 * never ends.
 */
export function seriesEnd(event: Omit<Schedulable, 'id' | 'exdates'>): string | null {
  if (!event.rrule) return event.endsAt
  const zone = zoneOf(event)
  const duration = Math.max(0, Date.parse(event.endsAt) - Date.parse(event.startsAt))
  const rule = ruleFor({ ...event, id: '', exdates: [] })
  const { until, count } = rule.origOptions
  if (!until && !count) return null
  let last: Date | null = null
  rule.all((date, i) => {
    last = date
    return i < MAX_OCCURRENCES
  })
  if (!last) return event.endsAt
  return new Date(fromFloating(last, zone) + duration).toISOString()
}

/* ------------------------------ Rule building ----------------------------- */

export type Frequency = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'

/** A rule in the shape the repeat editor works with. */
export interface RepeatOptions {
  freq: Frequency
  interval: number
  /** Weekly: the days. */
  byDay: Weekday[]
  /** Monthly: on the date ("day") or on e.g. the 2nd Tuesday ("weekday"). */
  monthlyBy: 'day' | 'weekday'
  /** How it ends: never, on a date (YYYY-MM-DD, inclusive) or after a count. */
  end: 'never' | 'until' | 'count'
  until: string | null
  count: number | null
}

/** Weekday code for a luxon weekday (1 = Monday). */
export function weekdayCode(luxonWeekday: number): Weekday {
  return WEEKDAYS[luxonWeekday - 1]
}

/** Which "nth weekday" a date is: 1..4, or -1 when it's the last of the month. */
export function nthWeekday(date: DateTime): number {
  const nth = Math.ceil(date.day / 7)
  return nth >= 5 ? -1 : nth
}

/** Builds the rule body for options, for a series starting on `start` (wall clock). */
export function buildRrule(options: RepeatOptions, start: DateTime): string {
  const parts = [`FREQ=${options.freq}`]
  if (options.interval > 1) parts.push(`INTERVAL=${Math.floor(options.interval)}`)
  if (options.freq === 'WEEKLY') {
    const days = options.byDay.length ? options.byDay : [weekdayCode(start.weekday)]
    parts.push(`BYDAY=${WEEKDAYS.filter((d) => days.includes(d)).join(',')}`)
  }
  if (options.freq === 'MONTHLY') {
    if (options.monthlyBy === 'weekday') {
      parts.push(`BYDAY=${weekdayCode(start.weekday)}`, `BYSETPOS=${nthWeekday(start)}`)
    } else {
      parts.push(`BYMONTHDAY=${start.day}`)
    }
  }
  if (options.end === 'until' && options.until) {
    // The end of that day on the event's own clock (floating).
    parts.push(`UNTIL=${options.until.replaceAll('-', '')}T235959Z`)
  } else if (options.end === 'count' && options.count) {
    parts.push(`COUNT=${Math.max(1, Math.floor(options.count))}`)
  }
  return parts.join(';')
}

/** Reads a rule body back into editor options (best effort for foreign rules). */
export function parseRrule(rule: string, start: DateTime): RepeatOptions {
  const map = new Map(
    rule
      .replace(/^RRULE:/, '')
      .split(';')
      .map((part) => part.split('=') as [string, string])
  )
  const freq = (map.get('FREQ') as Frequency) ?? 'WEEKLY'
  const byDayRaw = map.get('BYDAY')?.split(',') ?? []
  const until = map.get('UNTIL')
  return {
    freq,
    interval: Number(map.get('INTERVAL') ?? 1) || 1,
    byDay: byDayRaw.map((d) => d.slice(-2) as Weekday).filter((d) => WEEKDAYS.includes(d)),
    monthlyBy: map.has('BYSETPOS') || /^[+-]?\d/.test(byDayRaw[0] ?? '') ? 'weekday' : 'day',
    end: until ? 'until' : map.has('COUNT') ? 'count' : 'never',
    until: until ? `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}` : null,
    count: map.has('COUNT') ? Number(map.get('COUNT')) : null,
    ...(freq === 'WEEKLY' && !byDayRaw.length ? { byDay: [weekdayCode(start.weekday)] } : {}),
  }
}

/** The same rule, ended so that its last occurrence starts before `before` (wall clock). */
export function endRuleBefore(rule: string, before: DateTime): string {
  const lastDay = before.minus({ seconds: 1 })
  const until = `${lastDay.toFormat('yyyyMMdd')}T${lastDay.toFormat('HHmmss')}Z`
  const kept = rule
    .replace(/^RRULE:/, '')
    .split(';')
    .filter((part) => !/^(UNTIL|COUNT)=/.test(part))
  return [...kept, `UNTIL=${until}`].join(';')
}

const DAY_NAMES: Record<Weekday, string> = {
  MO: 'Monday',
  TU: 'Tuesday',
  WE: 'Wednesday',
  TH: 'Thursday',
  FR: 'Friday',
  SA: 'Saturday',
  SU: 'Sunday',
}
const ORDINALS: Record<string, string> = {
  '1': 'first',
  '2': 'second',
  '3': 'third',
  '4': 'fourth',
  '-1': 'last',
}

function joinList(items: string[]) {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

/** A rule in plain words, e.g. "Every 2 weeks on Monday and Wednesday, 10 times". */
export function describeRrule(rule: string | null, start: DateTime): string {
  if (!rule) return 'Does not repeat'
  const o = parseRrule(rule, start)
  const unit = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' }[o.freq]
  let text =
    o.interval > 1
      ? `Every ${o.interval} ${unit}s`
      : `${{ DAILY: 'Daily', WEEKLY: 'Weekly', MONTHLY: 'Monthly', YEARLY: 'Yearly' }[o.freq]}`
  if (o.freq === 'WEEKLY') {
    const days = o.byDay
    const weekdays: Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR']
    if (days.length === 5 && weekdays.every((d) => days.includes(d))) text += ' on weekdays'
    else if (days.length === 7) text += ' on every day'
    else text += ` on ${joinList(days.map((d) => DAY_NAMES[d]))}`
  } else if (o.freq === 'MONTHLY') {
    text +=
      o.monthlyBy === 'weekday'
        ? ` on the ${ORDINALS[String(nthWeekday(start))]} ${DAY_NAMES[weekdayCode(start.weekday)]}`
        : ` on day ${start.day}`
  } else if (o.freq === 'YEARLY') {
    text += ` on ${start.toFormat('MMMM d')}`
  }
  if (o.end === 'until' && o.until) {
    text += `, until ${DateTime.fromISO(o.until).toFormat('MMM d, yyyy')}`
  } else if (o.end === 'count' && o.count) {
    text += o.count === 1 ? ', once' : `, ${o.count} times`
  }
  return text
}

/* ------------------------------ Wall clocks ------------------------------ */

/** The wall clock of an instant in a zone, as a UTC DateTime (floating). */
export function wallOf(value: DateTime, zone: string) {
  return DateTime.fromObject(value.setZone(zone).toObject(), { zone: 'utc' })
}

/** Back from a floating wall clock to the instant it is in the zone. */
export function fromWall(wall: DateTime, zone: string) {
  return DateTime.fromObject(wall.toObject(), { zone }).toUTC()
}

/**
 * Moves an instant by the wall-clock difference between two others in a
 * zone, so "an hour later" stays an hour later on the clock across DST.
 */
export function shiftWall(value: DateTime, from: DateTime, to: DateTime, zone: string) {
  return fromWall(wallOf(value, zone).plus(wallOf(to, zone).diff(wallOf(from, zone))), zone)
}

/** The zone an event's rule runs in: its own, or UTC for all-day events. */
export function ruleZone(event: { allDay: boolean; timeZone: string }) {
  return event.allDay ? 'utc' : event.timeZone || 'utc'
}
