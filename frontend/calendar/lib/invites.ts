/** An invite that came by email, added to the calendar from the Email tab. */
import { toast } from 'vue-sonner'
import { parseIcs } from '@shared/calendar/ical'
import { ready } from '~/calendar/lib/start'
import { defaultCalendar, importEvents, liveEvents, user } from '~/calendar/lib/store'
import { zone } from '~/calendar/lib/time'

/** Puts the invite's event in the default calendar, once, with the usual reminder. */
export async function addInvite(text: string) {
  await ready()
  const calendar = defaultCalendar.value
  if (!calendar) {
    throw new Error('Your calendars haven’t loaded yet. Check your connection and try again.')
  }
  const { events } = parseIcs(text, zone.value, () => crypto.randomUUID())
  if (!events.length) throw new Error("This invite's event couldn't be read.")
  const known = events.some((event) =>
    liveEvents.value.some(
      (e) => e.title === event.title && Date.parse(e.startsAt) === Date.parse(event.startsAt)
    )
  )
  if (known) {
    toast.info('It’s already in your calendar')
    return
  }
  const reminder = user.value?.defaultReminder ?? null
  const now = new Date().toISOString()
  importEvents(
    calendar.id,
    events.map((event) => ({
      ...event,
      reminders:
        event.reminders.length || event.allDay || reminder === null ? event.reminders : [reminder],
      calendarId: calendar.id,
      color: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    }))
  )
  toast.success(`Added to ${calendar.name}`, { description: events[0].title })
}
