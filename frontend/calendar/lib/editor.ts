/**
 * The event editor and the event details panel: which one is open, for
 * which event, and the draft being edited. A draft keeps dates and times
 * as the form shows them; toFields turns it into what the API stores.
 */
import { reactive } from 'vue'
import { toast } from 'vue-sonner'
import { DateTime } from 'luxon'
import { buildRrule, parseRrule, ruleZone, type RepeatOptions } from '@shared/calendar/recurrence'
import { defaultCalendar, store, user, writableCalendars } from '~/calendar/lib/store'
import { floatingToZone, now, zone, zoneToFloating } from '~/calendar/lib/time'
import type { Shown } from '~/calendar/lib/occurrences'
import type { CalEvent, EventFields } from '~/calendar/lib/types'

export interface Draft {
  title: string
  allDay: boolean
  startDate: string // yyyy-MM-dd
  startTime: string // HH:mm
  endDate: string
  endTime: string
  timeZone: string
  repeat: RepeatOptions | null
  calendarId: string
  color: string | null
  url: string
  busy: boolean
  location: string
  description: string
  reminders: number[]
}

/** Reminders for all-day events count from midnight: -540 is 9 AM on the day. */
export const ALL_DAY_REMINDERS = [
  { value: -540, label: 'On the day at 9 AM' },
  { value: 900, label: 'The day before at 9 AM' },
  { value: 2340, label: '2 days before at 9 AM' },
  { value: 9540, label: 'A week before at 9 AM' },
]
export const TIMED_REMINDERS = [0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10080]

export const ui = reactive({
  editor: null as null | {
    /** The event being changed (null for a new one) and the occurrence opened. */
    eventId: string | null
    occurrenceStart: string | null
    draft: Draft
    /** The draft as it was opened, to tell what changed. */
    original: string
  },
  details: null as null | { eventId: string; occurrenceStart: string; key: string },
})

const D = 'yyyy-MM-dd'
const T = 'HH:mm'

function draftFrom(
  start: DateTime,
  end: DateTime,
  allDay: boolean,
  base: Partial<Draft> = {}
): Draft {
  return {
    title: '',
    allDay,
    startDate: start.toFormat(D),
    startTime: start.toFormat(T),
    // All-day ends are exclusive in storage; the form shows the last day.
    endDate: (allDay ? end.minus({ days: 1 }) : end).toFormat(D),
    endTime: end.toFormat(T),
    timeZone: zone.value,
    repeat: null,
    calendarId: defaultCalendar.value?.id ?? writableCalendars.value[0]?.id ?? '',
    color: null,
    url: '',
    busy: true,
    location: '',
    description: '',
    reminders: [],
    ...base,
  }
}

/** Opens the editor for a new event, at a time picked on the grid or the next half hour. */
export function openNewEvent(
  options: { start?: DateTime; end?: DateTime; allDay?: boolean; calendarId?: string } = {}
) {
  if (!defaultCalendar.value) {
    // The first visit, before the server could be reached.
    toast.error('Your calendars haven’t loaded yet. Check your connection and try again.')
    return
  }
  const duration = user.value?.defaultDuration ?? 60
  const allDay = options.allDay ?? false
  let start = options.start
  if (!start) {
    const next = now().plus({ minutes: 30 })
    start = next.set({ minute: next.minute < 30 ? 0 : 30, second: 0, millisecond: 0 })
  } else if (allDay) {
    start = start.startOf('day')
  }
  const end = options.end ?? (allDay ? start.plus({ days: 1 }) : start.plus({ minutes: duration }))
  const reminder = user.value?.defaultReminder
  const draft = draftFrom(start, end, allDay, {
    calendarId: options.calendarId ?? defaultCalendar.value?.id ?? '',
    reminders: allDay ? [] : reminder !== null && reminder !== undefined ? [reminder] : [],
  })
  ui.details = null
  ui.editor = { eventId: null, occurrenceStart: null, draft, original: JSON.stringify(draft) }
}

/** Opens the editor on an occurrence (its own times; the series' rule). */
export function openEditor(shown: Pick<Shown, 'event' | 'start' | 'end' | 'occurrenceStart'>) {
  const event = shown.event
  const startWall = DateTime.fromISO(event.startsAt, { zone: ruleZone(event) })
  const draft = draftFrom(
    shown.start.setZone(event.allDay ? zone.value : event.timeZone),
    shown.end.setZone(event.allDay ? zone.value : event.timeZone),
    event.allDay,
    {
      title: event.title,
      timeZone: event.timeZone,
      repeat: event.rrule ? parseRrule(event.rrule, startWall) : null,
      calendarId: event.calendarId,
      color: event.color,
      url: event.url ?? '',
      busy: event.busy,
      location: event.location ?? '',
      description: event.description ?? '',
      reminders: [...event.reminders],
    }
  )
  ui.details = null
  ui.editor = {
    eventId: event.id,
    occurrenceStart: shown.occurrenceStart,
    draft,
    original: JSON.stringify(draft),
  }
}

/** Opens a copy of an event as a new one. */
export function duplicate(shown: Pick<Shown, 'event' | 'start' | 'end' | 'occurrenceStart'>) {
  openEditor(shown)
  if (!ui.editor) return
  ui.editor.eventId = null
  ui.editor.occurrenceStart = null
  ui.editor.draft.title = `${ui.editor.draft.title} (copy)`
  ui.editor.original = ''
}

export function openDetails(shown: Pick<Shown, 'event' | 'occurrenceStart' | 'key'>) {
  ui.details = { eventId: shown.event.id, occurrenceStart: shown.occurrenceStart, key: shown.key }
}

export function closeEditor() {
  ui.editor = null
}

/** The start and end a draft describes, as instants (all-day: floating UTC). */
export function draftTimes(draft: Draft) {
  if (draft.allDay) {
    const start = zoneToFloating(DateTime.fromISO(draft.startDate))
    const lastDay = zoneToFloating(DateTime.fromISO(draft.endDate))
    return { start, end: DateTime.max(lastDay, start).plus({ days: 1 }) }
  }
  const start = DateTime.fromISO(`${draft.startDate}T${draft.startTime}`, { zone: draft.timeZone })
  const end = DateTime.fromISO(`${draft.endDate}T${draft.endTime}`, { zone: draft.timeZone })
  return { start, end }
}

/** What's wrong with a draft, if anything, as one sentence per field. */
export function draftProblems(draft: Draft) {
  const problems: Partial<Record<'title' | 'end' | 'calendar' | 'url', string>> = {}
  if (!draft.title.trim()) problems.title = 'Give the event a title.'
  const { start, end } = draftTimes(draft)
  if (!start.isValid || !end.isValid) problems.end = 'Pick a start and an end.'
  else if (end < start) problems.end = 'The event has to end after it starts.'
  if (!store.calendars[draft.calendarId]) problems.calendar = 'Pick a calendar.'
  if (draft.url.trim() && !normalizeUrl(draft.url))
    problems.url = 'Use a web address, like https://meet.example.com/abc.'
  return problems
}

/** A link as typed ("zoom.us/j/1" too) as an https address, or null. */
export function normalizeUrl(value: string) {
  const text = value.trim()
  if (!text) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`
  try {
    const url = new URL(withScheme)
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.includes('.')
      ? url.toString()
      : null
  } catch {
    return null
  }
}

export function toFields(draft: Draft): EventFields {
  const { start, end } = draftTimes(draft)
  const ruleStart = draft.allDay ? start : start.setZone(draft.timeZone)
  return {
    calendarId: draft.calendarId,
    title: draft.title.trim(),
    description: draft.description.trim() || null,
    location: draft.location.trim() || null,
    color: draft.color,
    url: normalizeUrl(draft.url),
    busy: draft.busy,
    allDay: draft.allDay,
    startsAt: start.toUTC().toISO()!,
    endsAt: end.toUTC().toISO()!,
    timeZone: draft.timeZone,
    rrule: draft.repeat ? buildRrule(draft.repeat, ruleStart) : null,
    reminders: [...new Set(draft.reminders)].sort((a, b) => a - b),
  }
}

/** An event's own times as an occurrence, for opening a one-off event. */
export function asShown(event: CalEvent) {
  const start = event.allDay
    ? floatingToZone(Date.parse(event.startsAt))
    : DateTime.fromISO(event.startsAt, { zone: zone.value })
  const end = event.allDay
    ? floatingToZone(Date.parse(event.endsAt))
    : DateTime.fromISO(event.endsAt, { zone: zone.value })
  return {
    event,
    start,
    end,
    occurrenceStart: event.startsAt,
    key: `${event.id}:${event.startsAt}`,
  }
}
