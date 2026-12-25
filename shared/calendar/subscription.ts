/**
 * Turning a subscribed calendar's .ics text into its events, the same way on
 * the server (app/services/subscription_service.ts) and in the app when it
 * runs without a server (frontend/lib/store.ts). Both make the same ids, so
 * alarm settings for an event still match after the calendar moves from the
 * device to an account.
 */
import { DateTime } from 'luxon'
import { parseIcs, type IcsEvent } from './ical.js'
import { seriesEnd } from './recurrence.js'

/** Look at a subscribed calendar's link again once it's this old. */
export const REFRESH_AFTER_MINUTES = 30
/** Events kept from one link (the newest, if there are more). */
export const MAX_EVENTS = 5000
/** One-off events that ended longer ago than this are left out. */
export const KEEP_PAST_DAYS = 400

async function sha256Hex(text: string) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * A stable id for an event from a link, so it keeps its id (and anyone's
 * alarm settings for it) every time the link is read again.
 */
export async function stableId(calendarId: string, uid: string, original: string | null) {
  const hex = await sha256Hex(`${calendarId}\n${uid}\n${original ?? ''}`)
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    ((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16) + hex.slice(18, 20),
    hex.slice(20, 32),
  ].join('-')
}

const utc = (iso: string) => DateTime.fromISO(iso, { zone: 'utc' }).toISO()!

export interface SubscriptionEvents {
  /** With stable ids (UTC times), series before their moved occurrences. */
  events: IcsEvent[]
  skipped: number
  name: string | null
}

/** The events a subscribed calendar should have for the link's `text`. */
export async function subscriptionEvents(
  calendarId: string,
  text: string,
  makeId: () => string,
  now = DateTime.utc()
): Promise<SubscriptionEvents> {
  const parsed = parseIcs(text, 'UTC', makeId, 'Busy')
  const cutoff = now.minus({ days: KEEP_PAST_DAYS }).toISO()!

  // Stable ids, with moved occurrences pointing at their series' new id.
  const ids = new Map<string, string>()
  const taken = new Set<string>()
  for (const e of parsed.events) {
    let id = await stableId(calendarId, e.uid ?? e.id, e.originalStartsAt)
    // Two events with the same UID (a broken feed): keep both.
    for (let n = 1; taken.has(id); n++) {
      id = await stableId(calendarId, `${e.uid ?? e.id}#${n}`, e.originalStartsAt)
    }
    taken.add(id)
    ids.set(e.id, id)
  }
  // Endless series count as ending far in the future.
  const endOf = (e: IcsEvent) => (e.rrule ? (seriesEnd(e) ?? '9999') : utc(e.endsAt))
  const events = parsed.events
    .map((e) => ({ e, end: endOf(e) }))
    .filter(({ end }) => end >= cutoff)
    .sort((a, b) => (a.end < b.end ? 1 : -1))
    .slice(0, MAX_EVENTS)
    .map(({ e }) => ({
      ...e,
      id: ids.get(e.id)!,
      recurringEventId: e.recurringEventId ? (ids.get(e.recurringEventId) ?? null) : null,
    }))
  // Series first, so a moved occurrence's series exists.
  events.sort((a, b) => Number(!!a.recurringEventId) - Number(!!b.recurringEventId))
  return { events, skipped: parsed.skipped, name: parsed.name }
}
