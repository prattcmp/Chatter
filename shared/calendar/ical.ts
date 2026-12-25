/**
 * iCalendar (.ics, RFC 5545): writing a calendar for other apps to subscribe
 * to or import, and reading .ics files people import. Used by the server
 * (the private address) and the app (import and export on the device).
 *
 * Times with a zone are written with TZID and the IANA name, which Google,
 * Apple and Outlook all read; all-day events as dates.
 */
import { DateTime, Duration, IANAZone } from 'luxon'
import { validateRrule } from './recurrence.js'

export interface IcsEvent {
  id: string
  title: string
  description: string | null
  location: string | null
  url: string | null
  busy: boolean
  allDay: boolean
  startsAt: string
  endsAt: string
  timeZone: string
  rrule: string | null
  exdates: string[]
  reminders: number[]
  recurringEventId: string | null
  originalStartsAt: string | null
  updatedAt?: string
  /** The UID it had in the file it was read from. */
  uid?: string
}

/* --------------------------------- Writing -------------------------------- */

const escapeText = (value: string) =>
  value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')

/** Lines longer than 75 bytes continue on the next line after a space. */
function fold(line: string) {
  const bytes = new TextEncoder()
  if (bytes.encode(line).length <= 75) return line
  const parts: string[] = []
  let current = ''
  for (const char of line) {
    if (bytes.encode(current + char).length > (parts.length ? 74 : 75)) {
      parts.push(current)
      current = char
    } else {
      current += char
    }
  }
  parts.push(current)
  return parts.join('\r\n ')
}

const utcStamp = (iso: string) =>
  DateTime.fromISO(iso, { zone: 'utc' }).toFormat("yyyyMMdd'T'HHmmss'Z'")
const dateValue = (iso: string) => DateTime.fromISO(iso, { zone: 'utc' }).toFormat('yyyyMMdd')
const wallValue = (iso: string, zone: string) =>
  DateTime.fromISO(iso, { zone: 'utc' }).setZone(zone).toFormat("yyyyMMdd'T'HHmmss")

function timeProp(name: string, iso: string, event: IcsEvent) {
  if (event.allDay) return `${name};VALUE=DATE:${dateValue(iso)}`
  if (event.timeZone === 'UTC') return `${name}:${utcStamp(iso)}`
  return `${name};TZID=${event.timeZone}:${wallValue(iso, event.timeZone)}`
}

/** Our rules keep UNTIL on the event's clock; .ics wants UTC (or a date). */
function exportRule(event: IcsEvent) {
  return event
    .rrule!.split(';')
    .map((part) => {
      const [key, value] = part.split('=')
      if (key !== 'UNTIL') return part
      if (event.allDay) return `UNTIL=${value.slice(0, 8)}`
      const wall = DateTime.fromFormat(value.replace('Z', ''), "yyyyMMdd'T'HHmmss", {
        zone: event.timeZone,
      })
      return `UNTIL=${wall.toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'")}`
    })
    .join(';')
}

function alarm(minutes: number, title: string) {
  const sign = minutes >= 0 ? '-' : ''
  const trigger = Duration.fromObject({ minutes: Math.abs(minutes) }).shiftTo(
    'days',
    'hours',
    'minutes'
  )
  const parts = [
    trigger.days ? `${trigger.days}D` : '',
    trigger.hours || trigger.minutes ? 'T' : '',
    trigger.hours ? `${trigger.hours}H` : '',
    trigger.minutes ? `${trigger.minutes}M` : '',
  ].join('')
  return [
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeText(title)}`,
    `TRIGGER:${sign}P${parts || 'T0M'}`,
    'END:VALARM',
  ]
}

export function toIcs(name: string, events: IcsEvent[], domain = 'calendar.app') {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Calendar//Calendar app//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(name)}`,
  ]
  const now = utcStamp(new Date().toISOString())
  for (const event of events) {
    // An occurrence changed on its own shares its series' UID, with RECURRENCE-ID.
    const uid = `${event.recurringEventId ?? event.id}@${domain}`
    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${event.updatedAt ? utcStamp(event.updatedAt) : now}`
    )
    lines.push(timeProp('DTSTART', event.startsAt, event), timeProp('DTEND', event.endsAt, event))
    if (event.recurringEventId && event.originalStartsAt) {
      lines.push(timeProp('RECURRENCE-ID', event.originalStartsAt, event))
    }
    lines.push(`SUMMARY:${escapeText(event.title)}`)
    if (event.description) lines.push(`DESCRIPTION:${escapeText(event.description)}`)
    if (event.location) lines.push(`LOCATION:${escapeText(event.location)}`)
    if (event.url) lines.push(`URL:${event.url}`)
    if (!event.busy) lines.push('TRANSP:TRANSPARENT')
    if (event.rrule) {
      lines.push(`RRULE:${exportRule(event)}`)
      for (const exdate of event.exdates) lines.push(timeProp('EXDATE', exdate, event))
    }
    for (const minutes of event.reminders) lines.push(...alarm(minutes, event.title))
    lines.push('END:VEVENT')
  }
  lines.push('END:VCALENDAR')
  return lines.map(fold).join('\r\n') + '\r\n'
}

/* --------------------------------- Reading -------------------------------- */

interface Prop {
  name: string
  params: Record<string, string>
  value: string
}

const unescapeText = (value: string) =>
  value.replace(/\\([\\;,nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c))

function parseLine(line: string): Prop | null {
  // NAME;PARAM=a;PARAM="b:c":VALUE — the first colon outside quotes ends the name.
  let quoted = false
  let split = -1
  // eslint-disable-next-line @unicorn/no-for-loop -- the index is the answer
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted
    else if (line[i] === ':' && !quoted) {
      split = i
      break
    }
  }
  if (split < 0) return null
  const [name, ...rawParams] = line.slice(0, split).split(';')
  const params: Record<string, string> = {}
  for (const p of rawParams) {
    const eq = p.indexOf('=')
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '')
  }
  return { name: name.toUpperCase(), params, value: line.slice(split + 1) }
}

/** A DTSTART-like value as an instant (or a date, for VALUE=DATE). */
function readTime(prop: Prop, fallbackZone: string) {
  const value = prop.value.trim()
  if (prop.params.VALUE === 'DATE' || /^\d{8}$/.test(value)) {
    const date = DateTime.fromFormat(value.slice(0, 8), 'yyyyMMdd', { zone: 'utc' })
    return date.isValid ? { instant: date, allDay: true, zone: 'UTC' } : null
  }
  const utc = value.endsWith('Z')
  const zoneName = utc
    ? 'UTC'
    : prop.params.TZID && IANAZone.isValidZone(prop.params.TZID)
      ? prop.params.TZID
      : fallbackZone
  const time = DateTime.fromFormat(value.replace('Z', ''), "yyyyMMdd'T'HHmmss", { zone: zoneName })
  return time.isValid ? { instant: time.toUTC(), allDay: false, zone: zoneName } : null
}

/** An .ics rule body in our form: UNTIL on the event's own clock, no DTSTART. */
function importRule(rule: string, zone: string, allDay: boolean) {
  const parts = rule
    .split(';')
    .filter((p) => !/^(DTSTART|WKST)=/i.test(p))
    .map((part) => {
      const [key, value] = part.split('=')
      if (key.toUpperCase() !== 'UNTIL') return part
      if (/^\d{8}$/.test(value)) return `UNTIL=${value}T235959Z`
      const until = value.endsWith('Z')
        ? DateTime.fromFormat(value.replace('Z', ''), "yyyyMMdd'T'HHmmss", { zone: 'utc' }).setZone(
            allDay ? 'utc' : zone
          )
        : DateTime.fromFormat(value, "yyyyMMdd'T'HHmmss", { zone })
      return until.isValid ? `UNTIL=${until.toFormat("yyyyMMdd'T'HHmmss")}Z` : null
    })
    .filter(Boolean)
  const body = parts.join(';')
  return validateRrule(body) ? null : body
}

function readTrigger(value: string): number | null {
  const negative = value.startsWith('-')
  const duration = Duration.fromISO(value.replace(/^[+-]/, ''))
  if (!duration.isValid) return null
  const minutes = Math.round(duration.as('minutes'))
  return negative ? minutes : -minutes
}

export interface ParsedIcs {
  name: string | null
  /** Events with ids made from `makeId`; exceptions point at their series. */
  events: IcsEvent[]
  skipped: number
}

/**
 * Reads the events in an .ics file. Times without a zone are read in
 * `zone`. Cancelled events and ones that can't be read are skipped (counted).
 */
export function parseIcs(
  text: string,
  zone: string,
  makeId: () => string,
  /** The title of an event that has none (subscriptions that hide details say "Busy"). */
  untitled = 'Untitled event'
): ParsedIcs {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)
  let name: string | null = null
  let skipped = 0
  const blocks: Prop[][] = []
  let current: Prop[] | null = null
  let depth = 0 // inside VALARM and the like
  let alarmProps: Prop[] = []
  for (const line of lines) {
    if (!line.trim()) continue
    const prop = parseLine(line)
    if (!prop) continue
    if (prop.name === 'X-WR-CALNAME' && !current) name = unescapeText(prop.value)
    if (prop.name === 'BEGIN' && prop.value.toUpperCase() === 'VEVENT') {
      current = []
      depth = 0
    } else if (prop.name === 'END' && prop.value.toUpperCase() === 'VEVENT') {
      if (current) blocks.push(current)
      current = null
    } else if (current && prop.name === 'BEGIN') {
      depth++
      alarmProps = []
    } else if (current && prop.name === 'END') {
      depth--
      const trigger = alarmProps.find((p) => p.name === 'TRIGGER')
      if (
        prop.value.toUpperCase() === 'VALARM' &&
        trigger &&
        trigger.params.VALUE !== 'DATE-TIME'
      ) {
        current.push({ name: 'X-REMINDER', params: {}, value: trigger.value })
      }
    } else if (current && depth > 0) {
      alarmProps.push(prop)
    } else if (current) {
      current.push(prop)
    }
  }

  const byUid = new Map<string, IcsEvent>()
  const exceptions: { uid: string; event: IcsEvent }[] = []
  const events: IcsEvent[] = []
  for (const block of blocks) {
    const get = (n: string) => block.find((p) => p.name === n)
    const start = get('DTSTART') ? readTime(get('DTSTART')!, zone) : null
    if (!start || get('STATUS')?.value.toUpperCase() === 'CANCELLED') {
      skipped++
      continue
    }
    let end = get('DTEND') ? readTime(get('DTEND')!, zone)?.instant : null
    if (!end && get('DURATION')) {
      const duration = Duration.fromISO(get('DURATION')!.value)
      if (duration.isValid) end = start.instant.plus(duration)
    }
    end ??= start.allDay ? start.instant.plus({ days: 1 }) : start.instant.plus({ hours: 1 })
    if (end < start.instant || (start.allDay && +end === +start.instant)) {
      end = start.allDay ? start.instant.plus({ days: 1 }) : start.instant
    }
    const rruleProp = get('RRULE')
    const rule = rruleProp ? importRule(rruleProp.value, start.zone, start.allDay) : null
    const exdates = block
      .filter((p) => p.name === 'EXDATE')
      .flatMap((p) =>
        p.value.split(',').map((v) => readTime({ ...p, value: v }, start.zone)?.instant)
      )
      .filter((d) => d !== undefined)
      .map((d) => d.toUTC().toISO()!)
    const reminders = [
      ...new Set(block.filter((p) => p.name === 'X-REMINDER').map((p) => readTrigger(p.value))),
    ]
      .filter((m): m is number => m !== null && m >= -1440 && m <= 40320)
      .slice(0, 5)
    const url = get('URL')?.value.trim()
    const event: IcsEvent = {
      id: makeId(),
      title:
        unescapeText(get('SUMMARY')?.value ?? '')
          .trim()
          .slice(0, 200) || untitled,
      description: get('DESCRIPTION')
        ? unescapeText(get('DESCRIPTION')!.value).slice(0, 10000) || null
        : null,
      location: get('LOCATION')
        ? unescapeText(get('LOCATION')!.value).trim().slice(0, 300) || null
        : null,
      url: url && /^https?:\/\/\S+$/i.test(url) && url.length <= 2000 ? url : null,
      busy: get('TRANSP')?.value.toUpperCase() !== 'TRANSPARENT',
      allDay: start.allDay,
      startsAt: start.instant.toISO()!,
      endsAt: end.toUTC().toISO()!,
      timeZone: start.zone,
      rrule: rule,
      exdates: rule ? exdates : [],
      reminders,
      recurringEventId: null,
      originalStartsAt: null,
    }
    const uid = get('UID')?.value ?? event.id
    event.uid = uid
    const recurrenceId = get('RECURRENCE-ID')
    if (recurrenceId) {
      const original = readTime(recurrenceId, start.zone)
      if (original) {
        event.originalStartsAt = original.instant.toUTC().toISO()!
        event.rrule = null
        event.exdates = []
        exceptions.push({ uid, event })
        continue
      }
    }
    if (!byUid.has(uid)) byUid.set(uid, event)
    events.push(event)
  }

  // Occurrences changed on their own: their series skips the original time.
  for (const { uid, event } of exceptions) {
    const series = byUid.get(uid)
    if (series?.rrule) {
      event.recurringEventId = series.id
      series.exdates = [...new Set([...series.exdates, event.originalStartsAt!])]
    } else {
      event.originalStartsAt = null
    }
    events.push(event)
  }
  return { name, events, skipped }
}
