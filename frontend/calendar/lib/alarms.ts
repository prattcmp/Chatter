/**
 * Alarms and reminders for events.
 *
 * Every occurrence gets the alarm settings in effect for it (its own, its
 * series', its calendar's: shared/calendar/alarms.ts): when to ring (several
 * times for cascading alarms), which tone, how loud, whether it gets louder,
 * and what Snooze does. Events that start at the same moment share one alarm.
 *
 * - On iOS 26 and later, each alarm is a real system alarm (AlarmKit,
 *   lib/alarmkit.ts): it rings through Silent mode and Focus, with its tone
 *   and a Snooze button, even when the app is closed.
 * - Otherwise in the iOS app, each alarm is a notification scheduled on the
 *   phone (lib/alarm_notifications.ts), with the tone and Snooze / Dismiss.
 * - Only the next HORIZON_DAYS are scheduled; the schedule is rebuilt
 *   whenever events or settings change and when the app comes back.
 * - In a browser, while Chatter is open: the alarm screen with its tone,
 *   plus a system notification when its tab is in the background.
 *
 * While the app is open, whichever tab you're on, an alarm also shows the
 * alarm screen (components/alarm_screen.vue), and the Calendar tab shows a
 * countdown for the 15 minutes before it (Settings → Calendar → Alarms).
 */
import { DateTime } from 'luxon'
import { computed, ref, shallowRef } from 'vue'
import { isNative } from '~/calendar/lib/http'
import { calendars, liveEvents, onEventsChanged, signedIn, store } from '~/calendar/lib/store'
import { occurrencesIn, type Shown } from '~/calendar/lib/occurrences'
import { getItem, setItem } from '~/calendar/lib/storage'
import { formatTime, minutesToText, now } from '~/calendar/lib/time'
import { playTone, stopTone } from '~/calendar/lib/alarm_sound'
import {
  alarmNotifications,
  hasAlarmNotifications,
  toneFile,
} from '~/calendar/lib/alarm_notifications'
import {
  alarmKitStatus,
  requestAlarmKit,
  syncAlarmKit,
  type AlarmKitAuthorization,
} from '~/calendar/lib/alarmkit'
import {
  SNOOZE_OFF,
  SNOOZE_UNTIL_START,
  resolveAlarm,
  type AlarmSettings,
  type AlarmSound,
  type AlarmVolume,
  type ResolvedAlarm,
} from '@shared/calendar/alarms'
import type { AlarmSettingRecord } from '~/calendar/lib/types'

const HORIZON_DAYS = 14
const MAX_SCHEDULED = 60
/**
 * iOS keeps 64 notifications per app, the soonest ones, and the chats'
 * reminders about unread messages need some of them.
 */
const MAX_NOTIFICATIONS = 40
/** In a browser, timers are set for this far ahead and refreshed. */
const WEB_HORIZON_MS = 6 * 60 * 60 * 1000
/** How long before an alarm the in-app countdown shows. */
export const COUNTDOWN_MINUTES = 15
const SNOOZE_KEY = 'calendar.snoozes'

export interface Planned {
  id: number
  at: DateTime
  /** The title the alarm shows: the custom label, or the events' titles. */
  title: string
  body: string
  eventId: string
  occurrenceStart: string
  /** When the event starts. */
  start: string
  allDay: boolean
  minutesBefore: number
  sound: AlarmSound
  volume: AlarmVolume
  escalates: boolean
  snooze: number
  url: string | null
  /** Snoozed alarms come back after a reschedule. */
  snoozed?: boolean
  /** One of several alarms for the event (the title says how soon it starts). */
  cascade?: boolean
}

/** A stable 31-bit id (notification ids are ints). */
function idFor(key: string) {
  let hash = 2166136261
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 1 || 1
}

/** When a reminder fires: minutes before a timed start, or from midnight for all-day. */
export function reminderTime(o: Pick<Shown, 'start' | 'allDay'>, minutes: number) {
  return (o.allDay ? o.start.startOf('day') : o.start).minus({ minutes })
}

/* ------------------------------ Which settings ---------------------------- */

/** The series an occurrence belongs to (or the event itself, if it's a one-off). */
export const seriesIdOf = (o: Pick<Shown, 'event'>) => o.event.recurringEventId ?? o.event.id

/** The start that names an occurrence in its series, even after it was moved. */
export const occurrenceKeyOf = (o: Pick<Shown, 'event' | 'occurrenceStart'>) =>
  o.event.originalStartsAt ?? o.occurrenceStart

function index() {
  const byKey = new Map<string, AlarmSettings>()
  for (const r of Object.values(store.alarmSettings) as AlarmSettingRecord[]) {
    if (r.deletedAt) continue
    byKey.set(`${r.calendarId}|${r.eventId ?? ''}|${r.occurrenceStart ?? ''}`, r.settings)
  }
  return byKey
}

/** The alarm settings in effect for one occurrence. */
export function alarmFor(
  o: Pick<Shown, 'event' | 'occurrenceStart' | 'allDay' | 'recurring'>,
  byKey = index()
): ResolvedAlarm {
  const calendar = store.calendars[o.event.calendarId]
  const seriesId = seriesIdOf(o)
  return resolveAlarm({
    calendar: byKey.get(`${o.event.calendarId}||`),
    series: byKey.get(`${o.event.calendarId}|${seriesId}|`),
    occurrence: o.recurring
      ? byKey.get(`${o.event.calendarId}|${seriesId}|${occurrenceKeyOf(o)}`)
      : undefined,
    reminders: o.event.reminders,
    allDay: o.allDay,
    subscribed: !!calendar?.subscribed,
  })
}

/* ---------------------------------- Plan ---------------------------------- */

function describe(o: Shown, minutes: number) {
  if (o.allDay) {
    const days = Math.round(o.start.startOf('day').diff(now().startOf('day'), 'days').days)
    const when = days <= 0 ? 'Today' : days === 1 ? 'Tomorrow' : o.start.toFormat('cccc, MMM d')
    return [when, 'all day', o.event.location].filter(Boolean).join(' · ')
  }
  const lead = minutes === 0 ? 'Starting now' : `In ${minutesToText(minutes)}`
  return [lead, formatTime(o.start), o.event.location].filter(Boolean).join(' · ')
}

export interface Upcoming {
  occurrence: Shown
  alarm: ResolvedAlarm
  /** When each alarm rings, earliest first. */
  times: DateTime[]
}

/** Every occurrence in the next `days` with the alarm settings it has (for Settings → Calendar → Alarms). */
export function upcomingAlarms(days = 7): Upcoming[] {
  const from = now()
  const byKey = index()
  return occurrencesIn(from, from.plus({ days }), { includeHidden: true })
    .filter((o) => o.start >= from)
    .map((occurrence) => {
      const alarm = alarmFor(occurrence, byKey)
      return {
        occurrence,
        alarm,
        times: alarm.leadTimes.map((m) => reminderTime(occurrence, m)),
      }
    })
    .filter((u) => u.alarm.leadTimes.length || u.alarm.customized)
}

export function plan(horizonDays = HORIZON_DAYS): Planned[] {
  const from = now()
  const to = from.plus({ days: horizonDays })
  const byKey = index()
  // Alarms also ring for hidden calendars: hiding is about the view.
  const planned = new Map<string, Planned>()
  for (const o of occurrencesIn(from.minus({ days: 8 }), to.plus({ days: 8 }), {
    includeHidden: true,
    events: liveEvents.value,
  })) {
    const alarm = alarmFor(o, byKey)
    if (!alarm.enabled || !alarm.leadTimes.length) continue
    const name = alarm.label ?? o.event.title
    for (const minutes of alarm.leadTimes) {
      const at = reminderTime(o, minutes)
      if (at <= from || at > to) continue
      // Events that start together share one alarm, with both titles.
      const shared = `${+o.start}:${+at}:${o.allDay}`
      const existing = planned.get(shared)
      if (existing) {
        if (!existing.title.split(' · ').includes(name)) existing.title += ` · ${name}`
        continue
      }
      // At the start, "until it starts" has nothing left to wait for.
      const snoozeFor =
        minutes <= 0 && alarm.snooze === SNOOZE_UNTIL_START ? SNOOZE_OFF : alarm.snooze
      planned.set(shared, {
        id: idFor(`${o.key}:${minutes}`),
        at,
        title: name,
        body: describe(o, minutes),
        eventId: o.event.id,
        occurrenceStart: o.occurrenceStart,
        start: o.start.toISO()!,
        allDay: o.allDay,
        minutesBefore: minutes,
        sound: alarm.sound,
        volume: alarm.volume,
        escalates: alarm.escalates,
        snooze: snoozeFor,
        url: o.event.url,
        cascade: !o.allDay && alarm.leadTimes.length > 1,
      })
    }
  }
  // With cascading alarms, each says how soon the event starts.
  for (const p of planned.values()) {
    if (p.cascade)
      p.title += p.minutesBefore === 0 ? ' · now' : ` · in ${minutesToText(p.minutesBefore)}`
  }
  const list = [...planned.values(), ...snoozes.value.filter((s) => s.at > from)]
  return list.sort((a, b) => +a.at - +b.at).slice(0, MAX_SCHEDULED)
}

/** The next alarm to ring, for the countdown (updated with each reschedule). */
export const nextAlarms = shallowRef<Planned[]>([])

/* --------------------------------- Snooze --------------------------------- */

const snoozes = shallowRef<Planned[]>([])

async function loadSnoozes() {
  const saved = await getItem<(Omit<Planned, 'at'> & { at: string })[]>(SNOOZE_KEY, [])
  snoozes.value = saved
    .map((s) => ({ ...s, at: DateTime.fromISO(s.at) }))
    .filter((s) => s.at.isValid && s.at > now())
}

function saveSnoozes() {
  void setItem(
    SNOOZE_KEY,
    snoozes.value.map((s) => ({ ...s, at: s.at.toISO() }))
  )
}

/** Rings the alarm again later: after its snooze minutes, or when the event starts. */
export function snooze(alarm: Planned) {
  if (alarm.snooze === SNOOZE_OFF) return null
  const start = DateTime.fromISO(alarm.start)
  const at = alarm.snooze === SNOOZE_UNTIL_START ? start : now().plus({ minutes: alarm.snooze })
  if (at <= now()) return null
  const again: Planned = {
    ...alarm,
    id: idFor(`snooze:${alarm.id}:${+at}`),
    at,
    body: alarm.allDay
      ? alarm.body
      : `${at >= start ? 'Starting now' : 'Snoozed'} · ${formatTime(start)}`,
    title: alarm.cascade ? alarm.title.replace(/ · (in .+|now)$/, '') : alarm.title,
    // Ringing at the start: nothing left to snooze until.
    snooze: alarm.snooze === SNOOZE_UNTIL_START ? SNOOZE_OFF : alarm.snooze,
    snoozed: true,
    cascade: false,
  }
  snoozes.value = [...snoozes.value.filter((s) => s.at > now()), again]
  saveSnoozes()
  reschedule()
  return at
}

/* ------------------------------ Ringing screen ---------------------------- */

/** The alarm ringing now, for the alarm screen. */
export const ringing = ref<Planned | null>(null)

function ring(alarm: Planned, options: { sound: boolean }) {
  ringing.value = alarm
  if (options.sound) {
    void playTone(alarm.sound, alarm.volume, { escalates: alarm.escalates, seconds: 60 })
  }
}

export function dismiss() {
  stopTone()
  ringing.value = null
}

export function snoozeRinging() {
  const alarm = ringing.value
  dismiss()
  return alarm ? snooze(alarm) : null
}

/* -------------------------------- Permission ------------------------------ */

/**
 * Whether alarms can show outside the app: granted; denied (turned off in
 * the device's or browser's settings); prompt (not asked yet); unsupported.
 */
export const permission = ref<'granted' | 'denied' | 'prompt' | 'unsupported'>('prompt')

async function checkPermission(ask: boolean) {
  if (isNative) {
    if (!hasAlarmNotifications()) {
      permission.value = 'unsupported'
      return false
    }
    let { state } = await alarmNotifications.permission()
    if (ask && state === 'prompt') ({ state } = await alarmNotifications.requestPermission())
    permission.value = state
  } else if (!('Notification' in window)) {
    permission.value = 'unsupported'
  } else {
    permission.value =
      Notification.permission === 'default'
        ? 'prompt'
        : (Notification.permission as 'granted' | 'denied')
  }
  return permission.value === 'granted'
}

/** Asks for permission to show alarms (from a tap). */
export async function allowNotifications() {
  if (isNative) {
    await checkPermission(true)
    reschedule()
    return permission.value
  }
  if (!('Notification' in window)) return 'unsupported'
  await Notification.requestPermission()
  await checkPermission(false)
  return permission.value
}

/* ---------------------------------- Apps ---------------------------------- */

/**
 * AlarmKit on this device: unavailable (not iOS 26+), or whether the person
 * allowed the app to set alarms. Denied falls back to notifications.
 */
export const alarmKit = ref<AlarmKitAuthorization>('unavailable')

let lastSignature = ''

async function cancelNotifications() {
  if (hasAlarmNotifications()) await alarmNotifications.sync({ alarms: [] })
}

/** iOS 26+: real alarms. Returns false when AlarmKit can't be used here. */
async function scheduleAlarmKit(planned: Planned[], signature: string) {
  let status = await alarmKitStatus()
  if (status.available && status.authorization === 'notDetermined' && planned.length) {
    status = await requestAlarmKit()
  }
  alarmKit.value = status.authorization
  if (!status.available || status.authorization === 'denied') return false
  if (status.authorization !== 'authorized' && planned.length) return false
  if (`kit:${signature}` === lastSignature) return true
  await syncAlarmKit(
    planned.map((p) => ({
      at: +p.at,
      start: +DateTime.fromISO(p.start),
      title: p.title,
      sound: p.sound,
      volume: p.volume,
      escalates: p.escalates,
      snooze: p.snooze,
    }))
  )
  // Alarms ring instead of notifications now.
  await cancelNotifications()
  lastSignature = `kit:${signature}`
  permission.value = 'granted'
  return true
}

async function scheduleNative(planned: Planned[]) {
  // Nothing changed: leave the OS's schedule alone (rebuilding it can drop
  // an alarm that is about to ring).
  const signature = JSON.stringify(
    planned.map((p) => [p.id, +p.at, p.title, p.body, p.sound, p.volume, p.escalates, p.snooze])
  )
  try {
    if (await scheduleAlarmKit(planned, signature)) return
  } catch (error) {
    console.warn('AlarmKit', error)
  }
  if (signature === lastSignature) return
  // Back from AlarmKit (turned off in Settings, say): clear its alarms.
  if (lastSignature.startsWith('kit:') || alarmKit.value === 'denied') {
    await syncAlarmKit([]).catch(() => undefined)
  }
  lastSignature = ''
  if (!hasAlarmNotifications()) return
  if (!planned.length || !(await checkPermission(true))) {
    await cancelNotifications()
    return
  }
  await alarmNotifications.sync({
    alarms: planned.slice(0, MAX_NOTIFICATIONS).map((p) => ({
      id: String(p.id),
      at: +p.at,
      title: p.title,
      body: p.body,
      sound: toneFile(p.sound, p.volume, p.escalates) ?? null,
      snoozable: p.snooze !== SNOOZE_OFF,
      data: JSON.stringify({ ...p, at: p.at.toISO() }),
    })),
  })
  lastSignature = signature
}

/** The alarm a notification was for, or null if it can't be read. */
function fromNotification(data: string): Planned | null {
  try {
    const alarm = JSON.parse(data) as Omit<Planned, 'at'> & { at: string }
    return alarm.eventId ? { ...alarm, at: DateTime.fromISO(alarm.at) } : null
  } catch {
    return null
  }
}

/* -------------------------------- Browsers -------------------------------- */

const timers = new Map<number, ReturnType<typeof setTimeout>>()

function fire(p: Planned) {
  timers.delete(p.id)
  snoozes.value = snoozes.value.filter((s) => s.id !== p.id)
  saveSnoozes()
  // Still there? (deleted or changed since it was set)
  if (!store.events[p.eventId] || store.events[p.eventId].deletedAt) return
  ring(p, { sound: true })
  if (
    document.visibilityState === 'hidden' &&
    'Notification' in window &&
    Notification.permission === 'granted'
  ) {
    const n = new Notification(p.title, {
      body: p.body,
      tag: String(p.id),
      requireInteraction: true,
    })
    n.onclick = () => {
      window.focus()
      n.close()
    }
  }
}

function scheduleWeb(planned: Planned[]) {
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
  const limit = Date.now() + WEB_HORIZON_MS
  for (const p of planned) {
    if (+p.at > limit) break
    timers.set(
      p.id,
      setTimeout(() => fire(p), Math.max(0, +p.at - Date.now()))
    )
  }
}

/* -------------------------------- Schedule -------------------------------- */

let tapped: ((eventId: string, occurrenceStart: string) => void) | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let refresh: ReturnType<typeof setInterval> | undefined

export function reschedule() {
  clearTimeout(timer)
  timer = setTimeout(() => {
    if (!signedIn.value) {
      // Signed out: nothing of that calendar rings, or stays on screen.
      snoozes.value = []
      dismiss()
    }
    const planned = signedIn.value ? plan() : []
    nextAlarms.value = planned.slice(0, 3)
    if (isNative) scheduleNative(planned).catch((e) => console.warn('Alarms', e))
    else {
      scheduleWeb(planned)
      void checkPermission(false)
    }
  }, 800)
}

/** Whether any calendar would ring at all (for the permission banner). */
export const hasAlarms = computed(() => nextAlarms.value.length > 0 && calendars.value.length > 0)

/** Starts keeping alarms scheduled; `onTap` opens the event an alarm was for. */
export async function startReminders(onTap: (eventId: string, occurrenceStart: string) => void) {
  tapped = onTap
  await loadSnoozes()
  onEventsChanged(reschedule)
  reschedule()
  clearInterval(refresh)
  // Roll the window forward while the app stays open.
  refresh = setInterval(reschedule, 30 * 60 * 1000)
  if (!isNative || !hasAlarmNotifications()) return
  // The app is open when an alarm comes: show the alarm screen too (the
  // notification plays the tone).
  await alarmNotifications.addListener('rang', ({ data }) => {
    const alarm = fromNotification(data)
    if (alarm && signedIn.value) ring(alarm, { sound: false })
  })
  await alarmNotifications.addListener('action', ({ action, data }) => {
    const alarm = fromNotification(data)
    if (!alarm || !signedIn.value) return
    snoozes.value = snoozes.value.filter((s) => s.id !== alarm.id)
    saveSnoozes()
    if (action === 'snooze') snooze(alarm)
    else if (action === 'open') tapped?.(alarm.eventId, alarm.occurrenceStart)
    if (ringing.value?.id === alarm.id) dismiss()
  })
}

/** Opens the event of the alarm on screen. */
export function openRinging() {
  const alarm = ringing.value
  dismiss()
  if (alarm) tapped?.(alarm.eventId, alarm.occurrenceStart)
}
