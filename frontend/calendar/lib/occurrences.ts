/**
 * What to draw: every occurrence of the visible events in a range of days,
 * placed on the screen's clock (lib/time.ts), plus the layout helpers the
 * month and time-grid views share.
 */
import { DateTime } from 'luxon'
import { expand } from '@shared/calendar/recurrence'
import { calendars, liveEvents, store } from '~/calendar/lib/store'
import { floatingToZone, zone } from '~/calendar/lib/time'
import type { CalEvent, Calendar } from '~/calendar/lib/types'

export interface Shown {
  /** Unique per occurrence: event id plus where the occurrence starts. */
  key: string
  event: CalEvent
  calendar: Calendar
  color: string
  start: DateTime
  end: DateTime
  allDay: boolean
  /** Where this occurrence starts as its series knows it. */
  occurrenceStart: string
  recurring: boolean
}

const DAY_MS = 86_400_000

/** Occurrences overlapping [from, to), in start order (all-day first per day). */
export function occurrencesIn(
  from: DateTime,
  to: DateTime,
  options: { includeHidden?: boolean; events?: CalEvent[] } = {}
): Shown[] {
  void zone.value // recompute when the zone changes
  const visible = new Set(
    calendars.value.filter((c) => options.includeHidden || c.isVisible).map((c) => c.id)
  )
  const result: Shown[] = []
  const fromMs = from.toMillis()
  const toMs = to.toMillis()
  for (const event of options.events ?? liveEvents.value) {
    if (!visible.has(event.calendarId)) continue
    const calendar = store.calendars[event.calendarId] as Calendar
    // All-day dates float: widen by a day each way, then filter on screen dates.
    const pad = event.allDay ? DAY_MS : 0
    for (const o of expand(event, fromMs - pad, toMs + pad)) {
      const start = event.allDay
        ? floatingToZone(o.start)
        : DateTime.fromMillis(o.start, { zone: zone.value })
      const end = event.allDay
        ? floatingToZone(o.end)
        : DateTime.fromMillis(o.end, { zone: zone.value })
      if (!(start < to && (end > from || (+end === +start && start >= from)))) continue
      result.push({
        key: `${event.id}:${o.occurrenceStart}`,
        event,
        calendar,
        color: event.color ?? calendar.color,
        start,
        end,
        allDay: event.allDay,
        occurrenceStart: o.occurrenceStart,
        recurring: o.recurring || !!event.recurringEventId,
      })
    }
  }
  return result.sort(
    (a, b) =>
      +a.start - +b.start ||
      Number(b.allDay) - Number(a.allDay) ||
      +b.end - +a.end ||
      a.event.title.localeCompare(b.event.title)
  )
}

/** Whether an occurrence takes a bar across days (all-day, or timed over midnight). */
export function spansDays(o: Shown) {
  if (o.allDay) return true
  const lastMoment = o.end.minus({ milliseconds: 1 })
  return !o.start.hasSame(lastMoment, 'day') && +o.end - +o.start >= 0
}

/* ------------------------------ Bars in a row ----------------------------- */

export interface Bar {
  item: Shown
  /** First and last column covered (0-based, inclusive) within the row. */
  startCol: number
  endCol: number
  lane: number
  /** Whether the event goes on before or after this row. */
  continuesBefore: boolean
  continuesAfter: boolean
}

/**
 * Lays multi-day bars into lanes for a row of `days` (a week in the month
 * view, the all-day strip in the time grid): longest and earliest first,
 * each in the first lane where it fits.
 */
export function packBars(items: Shown[], days: DateTime[]): Bar[] {
  // Days need not be one after another (weekends can be hidden).
  const bars: Bar[] = []
  for (const item of items) {
    const lastMoment = +item.end > +item.start ? item.end.minus({ milliseconds: 1 }) : item.start
    let startCol = -1
    let endCol = -1
    days.forEach((day, col) => {
      if (day.plus({ days: 1 }) > item.start && day <= lastMoment) {
        if (startCol === -1) startCol = col
        endCol = col
      }
    })
    if (startCol === -1) continue
    bars.push({
      item,
      startCol,
      endCol,
      lane: 0,
      continuesBefore: item.start < days[startCol],
      continuesAfter: item.end > days[endCol].plus({ days: 1 }),
    })
  }
  bars.sort((a, b) => a.startCol - b.startCol || b.endCol - b.startCol - (a.endCol - a.startCol))

  const lanes: number[] = [] // the last column taken in each lane
  for (const bar of bars) {
    let lane = lanes.findIndex((end) => end < bar.startCol)
    if (lane === -1) {
      lane = lanes.length
      lanes.push(-1)
    }
    lanes[lane] = bar.endCol
    bar.lane = lane
  }
  return bars
}

/* ------------------------- Side by side in a day -------------------------- */

export interface Placed {
  item: Shown
  /** Minutes from the start of the day, clipped to the day. */
  top: number
  bottom: number
  /** Horizontal place as fractions of the column. */
  left: number
  width: number
}

/** The shortest an event is drawn in the time grid, so it can be read and tapped. */
export const MIN_MINUTES = 20

/**
 * Places a day's timed events in the time grid: overlapping ones share the
 * width in columns, and an event stretches right over columns it doesn't
 * collide with.
 */
export function layoutDay(items: Shown[], day: DateTime): Placed[] {
  const dayEnd = day.plus({ days: 1 })
  const boxes = items
    .filter((o) => o.start < dayEnd && o.end > day)
    .map((item) => {
      const top = Math.max(0, item.start.diff(day, 'minutes').minutes)
      const bottom = Math.min(
        24 * 60,
        Math.max(top + MIN_MINUTES, item.end.diff(day, 'minutes').minutes)
      )
      return { item, top, bottom, col: 0, cols: 1, span: 1 }
    })
    .sort((a, b) => a.top - b.top || b.bottom - a.bottom)

  // Clusters: runs of boxes that overlap one another, directly or through others.
  const placed: Placed[] = []
  let cluster: typeof boxes = []
  let clusterEnd = -1
  const flush = () => {
    const columns: number[] = [] // bottom of the last box in each column
    for (const box of cluster) {
      let col = columns.findIndex((bottom) => bottom <= box.top)
      if (col === -1) {
        col = columns.length
        columns.push(0)
      }
      columns[col] = box.bottom
      box.col = col
    }
    for (const box of cluster) {
      box.cols = columns.length
      // Stretch over the columns to the right that are free for its whole time.
      let span = 1
      while (
        box.col + span < columns.length &&
        !cluster.some(
          (other) =>
            other.col === box.col + span && other.top < box.bottom && other.bottom > box.top
        )
      ) {
        span++
      }
      placed.push({
        item: box.item,
        top: box.top,
        bottom: box.bottom,
        left: box.col / box.cols,
        width: span / box.cols,
      })
    }
    cluster = []
    clusterEnd = -1
  }
  for (const box of boxes) {
    if (cluster.length && box.top >= clusterEnd) flush()
    cluster.push(box)
    clusterEnd = Math.max(clusterEnd, box.bottom)
  }
  if (cluster.length) flush()
  return placed
}
