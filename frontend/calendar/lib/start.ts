/**
 * Keeps the calendar in step while Chatter is open, whichever tab you're on:
 * alarms ring everywhere, not just on the Calendar tab.
 */
import { appState } from '~/lib/app_state'
import { router } from '~/router'
import { reschedule, startReminders } from '~/calendar/lib/alarms'
import { unlockAudio } from '~/calendar/lib/alarm_sound'
import { asShown, openDetails } from '~/calendar/lib/editor'
import { SYNC_INTERVAL_MS, eventById, openStore, store, sync } from '~/calendar/lib/store'
import { dayKey } from '~/calendar/lib/time'

/** On the other tabs, changes made elsewhere are looked for this often. */
const BACKGROUND_SYNC_MS = 5 * 60_000
/** The first visit waits this long at most for the calendars. */
const FIRST_WAIT_MS = 8000

let started = false

/** Opens an event's day with its details: from an alarm, say. */
function openEvent(eventId: string, occurrenceStart: string) {
  const event = eventById(eventId)
  if (!event) return
  const { start } = asShown({ ...event, startsAt: occurrenceStart })
  void router.push({ name: 'calendar', params: { view: 'day', date: dayKey(start) } })
  openDetails({ event, occurrenceStart, key: `${eventId}:${occurrenceStart}` })
}

const onCalendarTab = () => router.currentRoute.value.path.startsWith('/calendar')

/** Starts once, when the first page shows. Signed out, it only clears old alarms. */
export async function startCalendar() {
  if (started) return
  started = true
  // Browsers play sound only after a tap or click on the page.
  window.addEventListener('pointerdown', unlockAudio, { once: true })
  window.addEventListener('keydown', unlockAudio, { once: true })

  await openStore()
  await startReminders(openEvent)
  void sync()

  let last = Date.now()
  const refresh = () => {
    last = Date.now()
    void sync()
    reschedule()
  }
  // Back online, or the app or browser tab shown again.
  window.addEventListener('online', refresh)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh()
  })
  setInterval(() => {
    if (document.visibilityState !== 'visible') return
    if (!onCalendarTab() && Date.now() - last < BACKGROUND_SYNC_MS) return
    last = Date.now()
    void sync()
  }, SYNC_INTERVAL_MS)
  // Opening the tab shows what changed since.
  router.afterEach((to, from) => {
    if (to.path.startsWith('/calendar') && !from.path.startsWith('/calendar')) refresh()
  })
}

/** Before the tab's first page: this device's copy, or the first sync. Never throws. */
export async function ready() {
  if (!appState.user) return
  await openStore()
  if (store.user) return
  await Promise.race([sync(), new Promise((resolve) => setTimeout(resolve, FIRST_WAIT_MS))])
}
