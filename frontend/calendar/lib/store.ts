/**
 * Everything the Calendar tab knows: your settings, calendars and events.
 * It's kept on the device (so the calendar opens offline and instantly) and
 * synced with the server:
 *
 * - Changes apply here at once and wait in a queue; the queue is sent in
 *   order whenever the server can be reached, then the server's answer
 *   replaces the local guess (see lib/series.ts).
 * - GET /api/calendar/sync?since=… brings in what changed elsewhere.
 *
 * Ids are made here (UUIDs), so a change sent twice after a dropped
 * connection still lands once.
 */
import { computed, reactive, watch } from 'vue'
import { toast } from 'vue-sonner'
import { appState } from '~/lib/app_state'
import { ApiError, OfflineError, api } from '~/calendar/lib/http'
import { clearItems, getItem, setItem } from '~/calendar/lib/storage'
import { deleteLocal, newEvent, updateLocal, type Outcome } from '~/calendar/lib/series'
import type {
  AlarmSettingRecord,
  CalEvent,
  Calendar,
  EventFields,
  Invitation,
  Scope,
  Share,
  User,
} from '~/calendar/lib/types'
import type { AlarmSettings } from '@shared/calendar/alarms'

const CACHE_KEY = 'calendar'

/** One account's calendar as kept on this device. */
interface Cache {
  userId: number
  user: User | null
  calendars: Record<string, Calendar>
  events: Record<string, CalEvent>
  alarmSettings: Record<string, AlarmSettingRecord>
  invitations: Invitation[]
  serverTime: string | null
  queue: Mutation[]
  lastSyncedAt: string | null
}

/** How often to look for changes made elsewhere while the app is open. */
export const SYNC_INTERVAL_MS = 60_000

type Mutation =
  | { kind: 'createEvent'; body: Partial<CalEvent> & EventFields }
  | {
      kind: 'importEvents'
      body: { calendarId: string; events: (EventFields & Partial<CalEvent>)[] }
    }
  | {
      kind: 'updateEvent'
      id: string
      body: EventFields & { scope: Scope; occurrence: string; newId: string }
    }
  | { kind: 'deleteEvent'; id: string; query: { scope: Scope; occurrence: string } }
  | { kind: 'createCalendar'; body: Pick<Calendar, 'id' | 'name' | 'color' | 'isVisible'> }
  | {
      kind: 'updateCalendar'
      id: string
      body: Partial<Pick<Calendar, 'name' | 'color' | 'isVisible' | 'isDefault' | 'position'>>
    }
  | { kind: 'deleteCalendar'; id: string }
  | { kind: 'updateSettings'; body: Partial<Omit<User, 'id'>> }
  | {
      kind: 'saveAlarm'
      id: string
      body: Pick<AlarmSettingRecord, 'calendarId' | 'eventId' | 'occurrenceStart' | 'settings'>
    }
  | { kind: 'deleteAlarm'; id: string }

const state = reactive({
  /** Whose calendar this is: whoever is signed in to Chatter. */
  userId: null as number | null,
  /** Their calendar settings; null until the first sync. */
  user: null as User | null,
  calendars: {} as Record<string, Calendar>,
  events: {} as Record<string, CalEvent>,
  /** This account's alarm settings (shared/alarms.ts), by id. */
  alarmSettings: {} as Record<string, AlarmSettingRecord>,
  /** Calendars others offered to share, waiting for a yes or no. */
  invitations: [] as Invitation[],
  serverTime: null as string | null,
  queue: [] as Mutation[],
  /** idle: in step with the server; offline: changes are waiting for a connection. */
  status: 'idle' as 'idle' | 'syncing' | 'offline',
  lastSyncedAt: null as string | null,
  ready: false,
})

/** Read it anywhere; change it only through the functions below. */
export const store = state

export const user = computed(() => state.user)

export const signedIn = computed(() => state.userId !== null)

/** Calendars in their order. */
export const calendars = computed(() =>
  Object.values(state.calendars)
    .filter((c) => !c.deletedAt)
    .sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt))
)

/**
 * Calendars new events can go in: your own, and ones shared with you to
 * edit, but not subscribed ones (their events come from a link).
 */
export const writableCalendars = computed(() =>
  calendars.value.filter((c) => c.role !== 'view' && !c.subscribed)
)

export const ownCalendars = computed(() => calendars.value.filter((c) => c.role === 'owner'))

export const defaultCalendar = computed(
  () =>
    calendars.value.find((c) => c.isDefault && !c.subscribed) ??
    writableCalendars.value.find((c) => c.role === 'owner') ??
    writableCalendars.value[0] ??
    null
)

/** Whether this account may change events in a calendar. */
export const canEdit = (calendarId: string) => {
  const calendar = state.calendars[calendarId]
  return !!calendar && !calendar.deletedAt && calendar.role !== 'view' && !calendar.subscribed
}

/** Events that aren't deleted, in calendars that aren't. */
export const liveEvents = computed(() =>
  Object.values(state.events).filter(
    (e) => !e.deletedAt && state.calendars[e.calendarId] && !state.calendars[e.calendarId].deletedAt
  )
)

export const pendingChanges = computed(() => state.queue.length)

/** Listeners for "the events changed" (reminders reschedule on it). */
const changeListeners = new Set<() => void>()
export function onEventsChanged(listener: () => void) {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

/* --------------------------------- Saving --------------------------------- */

let saveTimer: ReturnType<typeof setTimeout> | undefined

/** Keeps the cache on the device (soon after a change, not on every one). */
function persist() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    if (state.userId === null) return
    void setItem(CACHE_KEY, {
      userId: state.userId,
      user: state.user,
      calendars: state.calendars,
      events: state.events,
      alarmSettings: state.alarmSettings,
      invitations: state.invitations,
      serverTime: state.serverTime,
      queue: state.queue,
      lastSyncedAt: state.lastSyncedAt,
    } satisfies Cache)
  }, 300)
}

function changed() {
  persist()
  for (const listener of changeListeners) listener()
}

/* --------------------------------- Account -------------------------------- */

/** Back to nothing, in memory. */
function empty() {
  clearTimeout(saveTimer)
  Object.assign(state, {
    userId: null,
    user: null,
    calendars: {},
    events: {},
    alarmSettings: {},
    invitations: [],
    serverTime: null,
    queue: [],
    status: 'idle',
    lastSyncedAt: null,
    ready: false,
  })
}

let opening: Promise<void> | null = null

/** Opens this device's copy of the signed-in account's calendar. */
export function openStore() {
  const id = appState.user?.id
  if (id === undefined || state.userId === id) return opening ?? Promise.resolve()
  empty()
  state.userId = id
  opening = (async () => {
    const cache = await getItem<Cache | null>(CACHE_KEY, null)
    if (state.userId !== id) return
    if (cache?.userId === id) {
      state.user = cache.user ?? null
      state.calendars = cache.calendars ?? {}
      state.events = cache.events ?? {}
      state.alarmSettings = cache.alarmSettings ?? {}
      state.invitations = cache.invitations ?? []
      state.serverTime = cache.serverTime ?? null
      state.queue = cache.queue ?? []
      state.lastSyncedAt = cache.lastSyncedAt ?? null
    } else if (cache) {
      // Someone else's, from before they signed out elsewhere.
      await clearItems()
    }
    state.ready = true
    for (const listener of changeListeners) listener()
  })()
  return opening
}

/** Signed out: this device's copy goes, and its alarms with it (see alarms.ts). */
export async function forgetStore() {
  empty()
  await clearItems()
  for (const listener of changeListeners) listener()
}

watch(
  () => appState.user?.id,
  (id) => void (id === undefined ? forgetStore() : openStore().then(() => sync()))
)

/* ---------------------------------- Sync ---------------------------------- */

function applyEvents(list: CalEvent[], deleted: string[] = []) {
  for (const event of list) state.events[event.id] = event
  for (const id of deleted) {
    const event = state.events[id]
    if (event)
      state.events[id] = { ...event, deletedAt: event.deletedAt ?? new Date().toISOString() }
  }
}

function applyOutcome(outcome: Outcome) {
  applyEvents(outcome.upserts, outcome.deleted)
}

async function send(mutation: Mutation) {
  switch (mutation.kind) {
    case 'createEvent': {
      const { data } = await api('POST', '/events', { body: mutation.body })
      applyEvents([data])
      return
    }
    case 'updateEvent': {
      const reply = await api('PUT', `/events/${mutation.id}`, { body: mutation.body })
      applyEvents(reply.data, reply.deleted)
      return
    }
    case 'deleteEvent': {
      const reply = await api('DELETE', `/events/${mutation.id}`, { query: mutation.query })
      applyEvents(reply.data, reply.deleted)
      return
    }
    case 'importEvents': {
      const { data } = await api('POST', '/events/import', { body: mutation.body })
      applyEvents(data)
      return
    }
    case 'createCalendar': {
      const { data } = await api('POST', '/calendars', { body: mutation.body })
      state.calendars[data.id] = data
      return
    }
    case 'updateCalendar': {
      const { data } = await api('PATCH', `/calendars/${mutation.id}`, { body: mutation.body })
      state.calendars[data.id] = data
      return
    }
    case 'deleteCalendar':
      await api('DELETE', `/calendars/${mutation.id}`)
      return
    case 'updateSettings': {
      const { data } = await api('PATCH', '/settings', { body: mutation.body })
      state.user = data
      return
    }
    case 'saveAlarm': {
      const { data } = await api('PUT', `/alarm-settings/${mutation.id}`, { body: mutation.body })
      state.alarmSettings[data.id] = data
      return
    }
    case 'deleteAlarm':
      await api('DELETE', `/alarm-settings/${mutation.id}`)
      return
  }
}

/** A change the server can't take (it was deleted elsewhere, say): dropped. */
function isGone(error: unknown) {
  return (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 401 &&
    error.status !== 429
  )
}

/** For an account's first visit: the zone its calendar starts in. */
const deviceTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

const MAX_SERVER_TRIES = 3
const failedTries = new WeakMap<Mutation, number>()

let running: Promise<void> | null = null
let again = false

/**
 * Sends waiting changes, then fetches what changed elsewhere. Calls while
 * one runs are folded into one more run after it.
 */
export function sync(): Promise<void> {
  if (!state.ready) return Promise.resolve()
  if (running) {
    again = true
    return running
  }
  running = (async () => {
    do {
      again = false
      await syncOnce()
    } while (again && state.ready)
  })().finally(() => (running = null))
  return running
}

async function syncOnce() {
  const account = state.userId
  /** Signed out, or in as someone else, while waiting for the server. */
  const left = () => state.userId !== account
  state.status = 'syncing'
  let refetchAll = false
  try {
    while (state.queue.length) {
      const mutation = state.queue[0]
      try {
        await send(mutation)
        if (left()) return
      } catch (error) {
        if (left()) return
        // A server error that keeps coming back would hold up every later
        // change, so after a few tries it's dropped like a refused one.
        const failing = error instanceof ApiError && error.status >= 500
        const tries = (failedTries.get(mutation) ?? 0) + 1
        failedTries.set(mutation, tries)
        if (!isGone(error) && !(failing && tries >= MAX_SERVER_TRIES)) throw error
        toast.error(`A change couldn't be saved: ${(error as Error).message}`)
        refetchAll = true
      }
      state.queue.shift()
      persist()
    }

    const since = refetchAll ? null : state.serverTime
    const { data } = await api('GET', '/sync', { query: { since, timeZone: deviceTimeZone } })
    if (left()) return
    if (data.full) {
      // Keep nothing the server no longer has.
      state.calendars = {}
      state.events = {}
      state.alarmSettings = {}
    }
    state.user = data.user
    state.invitations = data.invitations ?? []
    for (const record of (data.alarmSettings ?? []) as AlarmSettingRecord[]) {
      if (record.deletedAt) delete state.alarmSettings[record.id]
      else state.alarmSettings[record.id] = record
    }
    for (const calendar of data.calendars as Calendar[]) state.calendars[calendar.id] = calendar
    applyEvents(data.events)
    // Calendars no longer shared with this account go, with their events.
    if (Array.isArray(data.calendarIds)) dropAllBut(new Set(data.calendarIds as string[]))
    state.serverTime = data.serverTime
    state.lastSyncedAt = new Date().toISOString()
    state.status = 'idle'
  } catch (error) {
    if (left()) return
    state.status = error instanceof OfflineError || state.queue.length ? 'offline' : 'idle'
    if (!(error instanceof OfflineError) && !(error instanceof ApiError && error.status === 401)) {
      console.warn('Sync failed', error)
    }
  } finally {
    if (!left()) changed()
  }
}

function dropAllBut(keep: Set<string>) {
  for (const calendar of Object.values(state.calendars)) {
    if (keep.has(calendar.id) || calendar.deletedAt) continue
    delete state.calendars[calendar.id]
    for (const event of Object.values(state.events)) {
      if (event.calendarId === calendar.id) delete state.events[event.id]
    }
  }
}

function enqueue(mutation: Mutation) {
  if (!state.ready) return
  state.queue.push(mutation)
  changed()
  void sync()
}

/* ----------------------------- Event changes ------------------------------ */

export function createEvent(fields: EventFields): CalEvent {
  const event = newEvent(crypto.randomUUID(), fields)
  state.events[event.id] = event
  enqueue({ kind: 'createEvent', body: { id: event.id, ...fields } })
  return event
}

/**
 * Saves changes to an event. For a series, `scope` picks which occurrences
 * change, counted from `occurrence` (the one that was opened).
 */
export function updateEvent(
  id: string,
  fields: EventFields,
  scope: Scope = 'all',
  occurrence?: string
) {
  const event = state.events[id]
  if (!event) return
  const options = { scope, occurrence: occurrence ?? event.startsAt, newId: crypto.randomUUID() }
  applyOutcome(updateLocal(state.events, id, fields, options))
  enqueue({ kind: 'updateEvent', id, body: { ...fields, ...options } })
}

export function deleteEvent(id: string, scope: Scope = 'all', occurrence?: string) {
  const event = state.events[id]
  if (!event) return
  const query = { scope, occurrence: occurrence ?? event.startsAt }
  applyOutcome(deleteLocal(state.events, id, query))
  enqueue({ kind: 'deleteEvent', id, query })
}

/* ---------------------------- Calendar changes ---------------------------- */

function blankCalendar(name: string, color: string, now = new Date().toISOString()): Calendar {
  return {
    id: crypto.randomUUID(),
    name,
    color,
    isDefault: false,
    isVisible: true,
    role: 'owner',
    owner: null,
    hasFeed: false,
    subscribed: false,
    sourceUrl: null,
    fetchedAt: null,
    fetchError: null,
    position: ownCalendars.value.length,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  }
}

export function createCalendar(name: string, color: string) {
  const calendar = blankCalendar(name, color)
  state.calendars[calendar.id] = calendar
  enqueue({ kind: 'createCalendar', body: { id: calendar.id, name, color, isVisible: true } })
  return calendar
}

export function updateCalendar(
  id: string,
  changes: Partial<Pick<Calendar, 'name' | 'color' | 'isVisible' | 'isDefault' | 'position'>>
) {
  const calendar = state.calendars[id]
  if (!calendar) return
  if (changes.isDefault) {
    for (const other of Object.values(state.calendars)) other.isDefault = false
  }
  state.calendars[id] = { ...calendar, ...changes, updatedAt: new Date().toISOString() }
  enqueue({ kind: 'updateCalendar', id, body: changes })
}

/** Deletes one of your calendars, or leaves one shared with you. */
export function deleteCalendar(id: string) {
  const calendar = state.calendars[id]
  if (!calendar) return false
  if (calendar.role !== 'owner') {
    delete state.calendars[id]
    for (const event of Object.values(state.events)) {
      if (event.calendarId === id) delete state.events[event.id]
    }
    enqueue({ kind: 'deleteCalendar', id })
    return true
  }
  // Keep one calendar of your own to add events to.
  if (!calendar.subscribed && ownCalendars.value.filter((c) => !c.subscribed).length <= 1) {
    return false
  }
  const now = new Date().toISOString()
  state.calendars[id] = { ...calendar, deletedAt: now, isDefault: false }
  for (const event of Object.values(state.events)) {
    if (event.calendarId === id) event.deletedAt ??= now
  }
  const nextDefault = ownCalendars.value.find((c) => !c.subscribed)
  if (calendar.isDefault && nextDefault) {
    const next = nextDefault
    state.calendars[next.id] = { ...next, isDefault: true }
  }
  enqueue({ kind: 'deleteCalendar', id })
  return true
}

/**
 * Adds events read from an .ics file (lib/ical), in batches the server
 * takes at once. They show at once and sync like any other change.
 */
export function importEvents(calendarId: string, events: CalEvent[]) {
  for (const event of events) state.events[event.id] = { ...event, calendarId }
  for (let i = 0; i < events.length; i += 200) {
    enqueue({
      kind: 'importEvents',
      body: {
        calendarId,
        events: events.slice(i, i + 200).map((e) => ({
          id: e.id,
          calendarId,
          title: e.title,
          description: e.description,
          location: e.location,
          color: e.color,
          url: e.url,
          busy: e.busy,
          allDay: e.allDay,
          startsAt: e.startsAt,
          endsAt: e.endsAt,
          timeZone: e.timeZone,
          rrule: e.rrule,
          exdates: e.exdates,
          reminders: e.reminders,
          recurringEventId: e.recurringEventId,
          originalStartsAt: e.originalStartsAt,
        })),
      },
    })
  }
}

/* -------------------------- Subscribed calendars -------------------------- */
// The server reads the link, so these need a connection (not queued).

/** Subscribes to someone else's calendar by its .ics or webcal:// link. */
export async function subscribeCalendar(name: string, color: string, sourceUrl: string) {
  const { data } = await api('POST', '/calendars', {
    body: { id: crypto.randomUUID(), name, color, sourceUrl },
  })
  state.calendars[data.id] = data
  changed()
  await sync()
  return state.calendars[data.id] as Calendar
}

/** Reads a subscribed calendar's link again now (or a new link). */
export async function refreshCalendar(id: string, sourceUrl?: string) {
  const { data } = sourceUrl
    ? await api('PATCH', `/calendars/${id}`, { body: { sourceUrl } })
    : await api('POST', `/calendars/${id}/refresh`)
  state.calendars[data.id] = data
  changed()
  await sync()
  return state.calendars[data.id] as Calendar
}

/* ----------------------------- Alarm settings ----------------------------- */

export interface AlarmTarget {
  calendarId: string
  /** The series (or one-off event) id; none for the calendar's defaults. */
  eventId?: string | null
  /** With eventId: one occurrence, by its original start. */
  occurrenceStart?: string | null
}

const sameTarget = (r: AlarmSettingRecord, t: AlarmTarget) =>
  r.calendarId === t.calendarId &&
  r.eventId === (t.eventId ?? null) &&
  r.occurrenceStart === (t.occurrenceStart ?? null)

/** The settings saved for exactly this calendar, series or occurrence. */
export function alarmSettingFor(target: AlarmTarget) {
  return Object.values(state.alarmSettings).find((r) => sameTarget(r, target))
}

export function saveAlarmSettings(target: AlarmTarget, settings: AlarmSettings) {
  const existing = alarmSettingFor(target)
  const record: AlarmSettingRecord = {
    id: existing?.id ?? crypto.randomUUID(),
    calendarId: target.calendarId,
    eventId: target.eventId ?? null,
    occurrenceStart: target.occurrenceStart ?? null,
    settings,
    updatedAt: new Date().toISOString(),
    deletedAt: null,
  }
  state.alarmSettings[record.id] = record
  const { id, calendarId, eventId, occurrenceStart } = record
  enqueue({ kind: 'saveAlarm', id, body: { calendarId, eventId, occurrenceStart, settings } })
}

/** Goes back to the series' or calendar's settings. */
export function clearAlarmSettings(target: AlarmTarget) {
  const existing = alarmSettingFor(target)
  if (!existing) return
  delete state.alarmSettings[existing.id]
  enqueue({ kind: 'deleteAlarm', id: existing.id })
}

/* ----------------------- Sharing and private address ---------------------- */
// These need the server, so they're not queued: they fail while offline.

export async function listShares(calendarId: string): Promise<Share[]> {
  const reply = await api('GET', `/calendars/${calendarId}/shares`)
  return reply.data
}

export async function addShare(
  calendarId: string,
  email: string,
  role: Share['role']
): Promise<Share> {
  const reply = await api('POST', `/calendars/${calendarId}/shares`, { body: { email, role } })
  return reply.data
}

export async function changeShare(calendarId: string, shareId: number, role: Share['role']) {
  const reply = await api('PATCH', `/calendars/${calendarId}/shares/${shareId}`, { body: { role } })
  return reply.data as Share
}

export async function removeShare(calendarId: string, shareId: number) {
  await api('DELETE', `/calendars/${calendarId}/shares/${shareId}`)
}

/** Makes a new private address for a calendar (the old one stops working). */
export async function createFeed(calendarId: string): Promise<string> {
  const { data } = await api('POST', `/calendars/${calendarId}/feed`)
  const calendar = state.calendars[calendarId]
  if (calendar) calendar.hasFeed = true
  persist()
  return data.url
}

export async function deleteFeed(calendarId: string) {
  await api('DELETE', `/calendars/${calendarId}/feed`)
  const calendar = state.calendars[calendarId]
  if (calendar) calendar.hasFeed = false
  persist()
}

/** Says yes to a calendar someone shared; it shows, and its alarms ring, from then on. */
export async function acceptInvitation(invitation: Invitation) {
  await api('POST', `/invitations/${invitation.id}/accept`)
  state.invitations = state.invitations.filter((i) => i.id !== invitation.id)
  await sync()
}

export async function declineInvitation(invitation: Invitation) {
  await api('DELETE', `/invitations/${invitation.id}`)
  state.invitations = state.invitations.filter((i) => i.id !== invitation.id)
  persist()
}

/* -------------------------------- Settings -------------------------------- */

export function updateSettings(changes: Partial<Omit<User, 'id'>>) {
  if (!state.user) return
  state.user = { ...state.user, ...changes }
  enqueue({ kind: 'updateSettings', body: changes })
}

/** For tests and the event details: one event by id. */
export const eventById = (id: string) => state.events[id] as CalEvent | undefined
export const calendarById = (id: string) => state.calendars[id] as Calendar | undefined
