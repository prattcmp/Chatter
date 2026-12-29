import { createHash } from 'node:crypto'
import { test } from '@japa/runner'
import { pluck } from '#tests/api'
import { stableId, subscriptionEvents } from '#shared/calendar/subscription'

/** The server's ids before they moved to shared/ (they must not change). */
function nodeStableId(calendarId: string, uid: string, original: string | null) {
  const hex = createHash('sha256')
    .update(`${calendarId}\n${uid}\n${original ?? ''}`)
    .digest('hex')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    ((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16) + hex.slice(18, 20),
    hex.slice(20, 32),
  ].join('-')
}

const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:weekly@example.com
DTSTART:20990105T150000Z
DTEND:20990105T153000Z
RRULE:FREQ=WEEKLY
SUMMARY:Planning
END:VEVENT
BEGIN:VEVENT
UID:weekly@example.com
RECURRENCE-ID:20990112T150000Z
DTSTART:20990112T160000Z
DTEND:20990112T163000Z
SUMMARY:Planning (moved)
END:VEVENT
BEGIN:VEVENT
UID:old@example.com
DTSTART:20000101T100000Z
DTEND:20000101T110000Z
END:VEVENT
END:VCALENDAR
`

test.group('Subscribed calendar events', () => {
  test('ids stay the same, moved occurrences point at the series, old events are left out', async ({
    assert,
  }) => {
    for (const [calendar, uid, original] of [
      ['c1', 'a@b', null],
      ['5b1e7c1c-0000-4000-8000-000000000001', 'x', '2026-01-01T10:00:00.000Z'],
      ['c', 'ünïcode 🗓', null],
    ] as const) {
      assert.equal(await stableId(calendar, uid, original), nodeStableId(calendar, uid, original))
    }

    // Stable ids, moved occurrences point at the series, old events left out.
    let n = 0
    const makeId = () => `tmp-${++n}`
    const { events } = await subscriptionEvents('cal', ics, makeId)
    assert.lengthOf(events, 2)
    const [series, moved] = events
    assert.equal(series.id, nodeStableId('cal', 'weekly@example.com', null))
    assert.equal(moved.recurringEventId, series.id)
    assert.equal(moved.id, nodeStableId('cal', 'weekly@example.com', moved.originalStartsAt))
    const again = await subscriptionEvents('cal', ics, makeId)
    assert.deepEqual(
      pluck(again.events, 'id'),
      events.map((e) => e.id)
    )
  })
})
