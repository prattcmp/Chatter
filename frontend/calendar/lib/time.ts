/**
 * Dates and times as the calendar shows them: in the account's time zone
 * (Settings → Calendar → General), with its first day of the week and this device's
 * 12- or 24-hour clock.
 */
import { computed, ref, watch } from 'vue'
import { DateTime, Settings } from 'luxon'
import { user } from '~/calendar/lib/store'

export const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone

/** The zone everything is drawn in. */
export const zone = computed(() => user.value?.timeZone || deviceZone)

/** 0 Sunday, 1 Monday, 6 Saturday. */
export const weekStart = computed(() => user.value?.weekStart ?? 0)

/* --------------------------- Clock (this device) -------------------------- */

export type ClockSetting = 'system' | '12' | '24'
const CLOCK_KEY = 'calendar.clock'

function savedClock(): ClockSetting {
  try {
    const value = localStorage.getItem(CLOCK_KEY)
    return value === '12' || value === '24' ? value : 'system'
  } catch {
    return 'system'
  }
}

export const clock = ref<ClockSetting>(savedClock())

watch(clock, (value) => {
  try {
    if (value === 'system') localStorage.removeItem(CLOCK_KEY)
    else localStorage.setItem(CLOCK_KEY, value)
  } catch {
    // Not remembered; fine.
  }
})

const systemUses24 = !new Intl.DateTimeFormat([], { hour: 'numeric' })
  .formatToParts(new Date(2000, 0, 1, 13))
  .some((part) => part.type === 'dayPeriod')

export const uses24h = computed(() =>
  clock.value === 'system' ? systemUses24 : clock.value === '24'
)

/* ------------------------------- Formatting ------------------------------- */

/** "9:30 AM", "9 AM" or "09:30". */
export function formatTime(value: DateTime, options: { short?: boolean } = {}) {
  if (uses24h.value) return value.toFormat('HH:mm')
  if (options.short && value.minute === 0) return value.toFormat('h a')
  return value.toFormat('h:mm a')
}

/** "9:30" without AM/PM, for the first time of a range on the same half-day. */
export function formatTimeRange(start: DateTime, end: DateTime) {
  if (uses24h.value) return `${start.toFormat('HH:mm')} – ${end.toFormat('HH:mm')}`
  const samePeriod = start.toFormat('a') === end.toFormat('a') && start.hasSame(end, 'day')
  const first = start.minute === 0 ? start.toFormat('h') : start.toFormat('h:mm')
  return samePeriod
    ? `${first} – ${formatTime(end, { short: true })}`
    : `${formatTime(start, { short: true })} – ${formatTime(end, { short: true })}`
}

/** An hour label in the time grid: "9 AM" or "09:00". */
export function hourLabel(hour: number) {
  const value = DateTime.fromObject({ hour })
  return uses24h.value ? value.toFormat('HH:mm') : value.toFormat('h a')
}

/* ---------------------------------- Days ---------------------------------- */

export const now = () => DateTime.now().setZone(zone.value)
export const today = () => now().startOf('day')

/** yyyy-MM-dd, the key for a day everywhere in the app (URLs too). */
export const dayKey = (value: DateTime) => value.toFormat('yyyy-MM-dd')

/** A day key back to the start of that day in the calendar's zone. */
export function fromDayKey(key: string | undefined | null) {
  const parsed = key ? DateTime.fromISO(key, { zone: zone.value }) : null
  return parsed?.isValid ? parsed.startOf('day') : today()
}

/** The first day of the week holding `day`. */
export function startOfWeek(day: DateTime) {
  const weekday = day.weekday % 7 // Sunday 0 … Saturday 6
  return day.startOf('day').minus({ days: (weekday - weekStart.value + 7) % 7 })
}

/** The 7 weekday names from the first day of the week ("Sun", "Mon", …). */
export function weekdayNames(format: 'ccc' | 'cccccc' | 'ccccc' = 'ccc') {
  const first = startOfWeek(today())
  return Array.from({ length: 7 }, (_, i) => first.plus({ days: i }).toFormat(format))
}

/** Days from `start` up to (not including) `end`. */
export function daysBetween(start: DateTime, end: DateTime) {
  const days: DateTime[] = []
  for (let day = start.startOf('day'); day < end; day = day.plus({ days: 1 })) days.push(day)
  return days
}

/* ------------------------ Event times ←→ the screen ----------------------- */

/**
 * All-day events are stored at UTC midnight of their dates; on screen they
 * cover the same dates in the calendar's zone.
 */
export function floatingToZone(ms: number) {
  const d = DateTime.fromMillis(ms, { zone: 'utc' })
  return DateTime.fromObject({ year: d.year, month: d.month, day: d.day }, { zone: zone.value })
}

/** A local day back to how all-day events store it. */
export function zoneToFloating(day: DateTime) {
  return DateTime.fromObject({ year: day.year, month: day.month, day: day.day }, { zone: 'utc' })
}

export function minutesToText(minutes: number) {
  if (minutes % 10080 === 0) return `${minutes / 10080} week${minutes === 10080 ? '' : 's'}`
  if (minutes % 1440 === 0) return `${minutes / 1440} day${minutes === 1440 ? '' : 's'}`
  if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? '' : 's'}`
  return `${minutes} minute${minutes === 1 ? '' : 's'}`
}

// Weeks in luxon's own formatting follow the browser; keep it neutral.
Settings.defaultLocale = navigator.language || 'en-US'
