/** Records as the API sends them (see app/transformers on the server). */

/** Whose calendar it is, and how it works for them on every device. */
export interface User {
  id: number
  timeZone: string
  weekStart: number // 0 Sunday, 1 Monday, 6 Saturday
  defaultReminder: number | null
  defaultDuration: number
}

/** A calendar someone would like to share with you, before you've said yes. */
export interface Invitation {
  id: number
  role: 'edit' | 'view'
  calendar: { name: string; color: string }
  owner: { name: string | null; email: string | null }
}

export interface Calendar {
  id: string
  name: string
  color: string
  isDefault: boolean
  isVisible: boolean
  position: number
  /** owner: yours; edit or view: shared with you by `owner`. */
  role: 'owner' | 'edit' | 'view'
  owner: { name: string | null; email: string | null } | null
  /** Whether it has a private address for other apps (owner only). */
  hasFeed: boolean
  /** Follows someone else's .ics link; its events are read-only. */
  subscribed: boolean
  /** The link (owner only, since it can hold a secret). */
  sourceUrl: string | null
  /** When the link was last read, and why that failed if it did. */
  fetchedAt: string | null
  fetchError: string | null
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

export interface CalEvent {
  id: string
  calendarId: string
  title: string
  description: string | null
  location: string | null
  color: string | null
  url: string | null
  busy: boolean
  allDay: boolean
  startsAt: string
  endsAt: string
  timeZone: string
  rrule: string | null
  exdates: string[]
  recurringEventId: string | null
  originalStartsAt: string | null
  reminders: number[]
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

/** What the editor saves: everything about an event that a person sets. */
export interface EventFields {
  calendarId: string
  title: string
  description: string | null
  location: string | null
  color: string | null
  url: string | null
  busy: boolean
  allDay: boolean
  startsAt: string
  endsAt: string
  timeZone: string
  rrule: string | null
  reminders: number[]
}

export type Scope = 'all' | 'this' | 'following'

export interface Share {
  id: number
  email: string
  role: 'view' | 'edit'
  createdAt: string
}

/** This account's alarm settings for a calendar, an event or series, or one occurrence. */
export interface AlarmSettingRecord {
  id: string
  calendarId: string
  /** None: the calendar's defaults. The series (or one-off event) id otherwise. */
  eventId: string | null
  /** With eventId: just this occurrence, by the start it was first given. */
  occurrenceStart: string | null
  settings: import('@shared/calendar/alarms').AlarmSettings
  updatedAt: string
  deletedAt: string | null
}
