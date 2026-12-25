/**
 * .ics files on this device: exporting a calendar to a file (or the share
 * sheet in the apps) and importing one into a calendar. The format itself
 * is in shared/calendar/ical.ts.
 */
import { saveFile } from '~/lib/images'
import { parseIcs, toIcs } from '@shared/calendar/ical'
import { importEvents, liveEvents, store } from '~/calendar/lib/store'
import { zone } from '~/calendar/lib/time'
import type { CalEvent } from '~/calendar/lib/types'

const fileName = (name: string) => `${name.replace(/[^\w\- ]+/g, '').trim() || 'calendar'}.ics`

/** Saves a calendar as an .ics file; returns how it was handed over. */
export async function exportCalendar(calendarId: string) {
  const calendar = store.calendars[calendarId]
  if (!calendar) return 'cancelled'
  const events = liveEvents.value.filter((e) => e.calendarId === calendarId)
  // The host only makes the events' ids unique: no need to say whose it is.
  const text = toIcs(calendar.name, events, 'chatter.invalid')
  return saveFile(new File([text], fileName(calendar.name), { type: 'text/calendar' }))
}

/** Reads an .ics file into a calendar. Returns how many events came in and how many were left out. */
export async function importFile(file: File, calendarId: string) {
  if (file.size > 5 * 1024 * 1024)
    throw new Error('That file is over 5 MB. Try exporting a shorter range.')
  const text = await file.text()
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error("That file isn't an iCalendar (.ics) file.")
  const { events, skipped } = parseIcs(text, zone.value, () => crypto.randomUUID())
  const now = new Date().toISOString()
  const records: CalEvent[] = events.map((e) => ({
    ...e,
    calendarId,
    color: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  }))
  if (records.length) importEvents(calendarId, records)
  return { added: records.length, skipped }
}
