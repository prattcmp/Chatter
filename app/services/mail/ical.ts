import { DateTime } from 'luxon'

/**
 * Just enough iCalendar (RFC 5545) to show a meeting invite that came by
 * mail and answer it (iTIP, RFC 5546): the first event's title, time,
 * place, organizer and guests, and the calendar's METHOD (REQUEST for an
 * invite, CANCEL when it's called off).
 */

export type Person = { name: string; address: string; status?: string }

export type Invite = {
  method: string
  uid: string
  sequence: number
  summary: string
  description: string
  location: string
  start: string | null
  end: string | null
  allDay: boolean
  /** The time zone it was written in, when Chatter couldn't read it (times shown as written). */
  unknownZone: string | null
  organizer: Person | null
  attendees: Person[]
  status: string
}

type Prop = { name: string; params: Record<string, string>; value: string }

/** Windows' time zone names (Outlook uses them) for the most common zones. */
const WINDOWS_ZONES: Record<string, string> = {
  'Pacific Standard Time': 'America/Los_Angeles',
  'Mountain Standard Time': 'America/Denver',
  'Central Standard Time': 'America/Chicago',
  'Eastern Standard Time': 'America/New_York',
  'Atlantic Standard Time': 'America/Halifax',
  'Alaskan Standard Time': 'America/Anchorage',
  'Hawaiian Standard Time': 'Pacific/Honolulu',
  'GMT Standard Time': 'Europe/London',
  'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Romance Standard Time': 'Europe/Paris',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Central European Standard Time': 'Europe/Warsaw',
  'E. Europe Standard Time': 'Europe/Chisinau',
  'FLE Standard Time': 'Europe/Kiev',
  'GTB Standard Time': 'Europe/Bucharest',
  'Russian Standard Time': 'Europe/Moscow',
  'India Standard Time': 'Asia/Kolkata',
  'China Standard Time': 'Asia/Shanghai',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'Korea Standard Time': 'Asia/Seoul',
  'Singapore Standard Time': 'Asia/Singapore',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'New Zealand Standard Time': 'Pacific/Auckland',
  'E. South America Standard Time': 'America/Sao_Paulo',
  'SA Pacific Standard Time': 'America/Bogota',
  'UTC': 'UTC',
}

function unescapeText(value: string) {
  return value.replace(/\\([\\;,nN])/g, (_m, c: string) => (c === 'n' || c === 'N' ? '\n' : c))
}

export function escapeText(value: string) {
  return value.replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\r?\n/g, '\\n')
}

function parseLine(line: string): Prop | null {
  // NAME;PARAM=value;PARAM="quoted:value":VALUE
  let i = 0
  let inQuotes = false
  for (; i < line.length; i++) {
    const c = line[i]
    if (c === '"') inQuotes = !inQuotes
    else if (c === ':' && !inQuotes) break
  }
  if (i >= line.length) return null
  const head = line.slice(0, i)
  const value = line.slice(i + 1)
  const parts = head.match(/(?:[^;"]+|"[^"]*")+/g) ?? []
  const name = (parts.shift() ?? '').toUpperCase()
  const params: Record<string, string> = {}
  for (const part of parts) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).replace(/^"|"$/g, '')
  }
  return { name, params, value }
}

function person(prop: Prop): Person | null {
  const address = prop.value
    .replace(/^mailto:/i, '')
    .trim()
    .toLowerCase()
  if (!address.includes('@')) return null
  return {
    name: prop.params.CN ?? '',
    address,
    status: prop.params.PARTSTAT?.toUpperCase(),
  }
}

function readTime(prop: Prop | undefined): {
  at: DateTime | null
  allDay: boolean
  zone: string | null
} {
  if (!prop) return { at: null, allDay: false, zone: null }
  const value = prop.value.trim()
  if (prop.params.VALUE === 'DATE' || /^\d{8}$/.test(value)) {
    const at = DateTime.fromFormat(value.slice(0, 8), 'yyyyMMdd', { zone: 'UTC' })
    return { at: at.isValid ? at : null, allDay: true, zone: null }
  }
  if (value.endsWith('Z')) {
    const at = DateTime.fromFormat(value.slice(0, 15), "yyyyMMdd'T'HHmmss", { zone: 'UTC' })
    return { at: at.isValid ? at : null, allDay: false, zone: null }
  }
  const tzid = prop.params.TZID?.replace(/^\/+/, '')
  const zone = tzid ? (WINDOWS_ZONES[tzid] ?? tzid) : 'UTC'
  let at = DateTime.fromFormat(value.slice(0, 15), "yyyyMMdd'T'HHmmss", { zone })
  if (!at.isValid && tzid) {
    // A zone name Chatter doesn't know: the time as written.
    at = DateTime.fromFormat(value.slice(0, 15), "yyyyMMdd'T'HHmmss", { zone: 'UTC' })
    return { at: at.isValid ? at : null, allDay: false, zone: tzid }
  }
  return { at: at.isValid ? at : null, allDay: false, zone: null }
}

/** The first event of a calendar file, or null if there's none. */
export function parseInvite(text: string): Invite | null {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)
  let method = 'PUBLISH'
  let depth: string[] = []
  let event: Prop[] | null = null
  for (const line of lines) {
    if (!line.trim()) continue
    const prop = parseLine(line)
    if (!prop) continue
    if (prop.name === 'BEGIN') {
      depth.push(prop.value.toUpperCase())
      if (prop.value.toUpperCase() === 'VEVENT' && !event && depth.length === 2) event = []
      continue
    }
    if (prop.name === 'END') {
      const ended = depth.pop()
      if (ended === 'VEVENT' && event) break
      continue
    }
    if (depth.length === 1 && prop.name === 'METHOD') method = prop.value.trim().toUpperCase()
    else if (event && depth.at(-1) === 'VEVENT') event.push(prop)
  }
  depth = []
  if (!event) return null
  const get = (name: string) => event!.find((p) => p.name === name)
  const start = readTime(get('DTSTART'))
  let end = readTime(get('DTEND'))
  if (!end.at && start.at) {
    const duration = get('DURATION')?.value
    const match = duration?.match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/)
    if (match) {
      end = {
        at: start.at.plus({
          weeks: Number(match[1] ?? 0),
          days: Number(match[2] ?? 0),
          hours: Number(match[3] ?? 0),
          minutes: Number(match[4] ?? 0),
        }),
        allDay: start.allDay,
        zone: start.zone,
      }
    }
  }
  const organizer = get('ORGANIZER')
  return {
    method,
    uid: get('UID')?.value.trim() ?? '',
    sequence: Number(get('SEQUENCE')?.value ?? 0) || 0,
    summary: unescapeText(get('SUMMARY')?.value ?? '').trim(),
    description: unescapeText(get('DESCRIPTION')?.value ?? '')
      .trim()
      .slice(0, 5000),
    location: unescapeText(get('LOCATION')?.value ?? '').trim(),
    start: start.at?.toISO() ?? null,
    end: end.at?.toISO() ?? null,
    allDay: start.allDay,
    unknownZone: start.zone,
    organizer: organizer ? person(organizer) : null,
    attendees: event
      .filter((p) => p.name === 'ATTENDEE')
      .map(person)
      .filter((p): p is Person => p !== null),
    status: (get('STATUS')?.value ?? '').trim().toUpperCase(),
  }
}

const PARTSTAT = { accepted: 'ACCEPTED', tentative: 'TENTATIVE', declined: 'DECLINED' } as const
export type InviteAnswer = keyof typeof PARTSTAT

const stamp = (at: DateTime) => at.toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'")

/** The iTIP REPLY that answers an invite (RFC 5546 §3.2.3). */
export function inviteReply(invite: Invite, attendee: Person, answer: InviteAnswer) {
  const cn = (name: string) => (name ? `;CN="${name.replace(/"/g, "'")}"` : '')
  const lines = [
    'BEGIN:VCALENDAR',
    'PRODID:-//Chatter//Chatter//EN',
    'VERSION:2.0',
    'METHOD:REPLY',
    'BEGIN:VEVENT',
    `UID:${invite.uid}`,
    `DTSTAMP:${stamp(DateTime.now())}`,
    `SEQUENCE:${invite.sequence}`,
    ...(invite.start
      ? invite.allDay
        ? [
            `DTSTART;VALUE=DATE:${DateTime.fromISO(invite.start, { zone: 'UTC' }).toFormat('yyyyMMdd')}`,
          ]
        : [`DTSTART:${stamp(DateTime.fromISO(invite.start))}`]
      : []),
    ...(invite.end && !invite.allDay ? [`DTEND:${stamp(DateTime.fromISO(invite.end))}`] : []),
    `SUMMARY:${escapeText(invite.summary)}`,
    ...(invite.organizer
      ? [`ORGANIZER${cn(invite.organizer.name)}:mailto:${invite.organizer.address}`]
      : []),
    `ATTENDEE;PARTSTAT=${PARTSTAT[answer]}${cn(attendee.name)}:mailto:${attendee.address}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ]
  return lines.join('\r\n') + '\r\n'
}
