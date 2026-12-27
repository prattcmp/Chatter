import { test } from '@japa/runner'
import { parseIcs, toIcs, type IcsEvent } from '#shared/calendar/ical'
import { expand } from '#shared/calendar/recurrence'

let n = 0
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`

const base: IcsEvent = {
  id: 'a',
  title: 'Standup; daily, quick',
  description: 'Line one\nLine two',
  location: 'Room 4',
  url: 'https://meet.example.com/abc',
  busy: true,
  allDay: false,
  startsAt: '2027-03-01T14:00:00.000Z',
  endsAt: '2027-03-01T14:30:00.000Z',
  timeZone: 'America/New_York',
  rrule: 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20270329T235959Z',
  exdates: ['2027-03-08T14:00:00.000Z'],
  reminders: [10],
  recurringEventId: null,
  originalStartsAt: null,
}

test.group('iCalendar', () => {
  test('a changed occurrence and long lines survive a round trip', ({ assert }) => {
    const moved: IcsEvent = {
      ...base,
      id: 'b',
      title: 'Standup (late)',
      rrule: null,
      exdates: [],
      startsAt: '2027-03-15T14:00:00.000Z',
      endsAt: '2027-03-15T14:30:00.000Z',
      recurringEventId: 'a',
      originalStartsAt: '2027-03-15T13:00:00.000Z',
    }
    const text = toIcs('Work', [base, moved])
    assert.include(text, 'DTSTART;TZID=America/New_York:20270301T090000')
    assert.include(text, 'RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20270330T035959Z')
    assert.include(text, 'SUMMARY:Standup\\; daily\\, quick')
    assert.include(text, 'TRIGGER:-PT10M')

    const parsed = parseIcs(text, 'UTC', id)
    assert.equal(parsed.name, 'Work')
    const [series, single] = parsed.events
    assert.equal(series.title, base.title)
    assert.equal(series.description, base.description)
    assert.equal(series.timeZone, 'America/New_York')
    assert.equal(series.rrule, base.rrule)
    assert.deepEqual(series.reminders, [10])
    assert.equal(single.recurringEventId, series.id)
    assert.includeMembers(series.exdates, ['2027-03-08T14:00:00.000Z', '2027-03-15T13:00:00.000Z'])
    const starts = expand(series, Date.parse('2027-03-01'), Date.parse('2027-04-01')).map((o) =>
      new Date(o.start).toISOString().slice(0, 10)
    )
    assert.deepEqual(starts, ['2027-03-01', '2027-03-22', '2027-03-29'])

    // Long lines are folded and read back.
    const long = { ...base, rrule: null, exdates: [], description: 'é'.repeat(200) }
    const secondText = toIcs('X', [long])
    assert.isTrue(
      secondText.split('\r\n').every((line) => new TextEncoder().encode(line).length <= 75)
    )
    assert.equal(parseIcs(secondText, 'UTC', id).events[0].description, long.description)
  })

  test('reads all-day events, durations, free time and cancelled events', ({ assert }) => {
    const text = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:1',
      'DTSTART;VALUE=DATE:20270704',
      'SUMMARY:Holiday',
      'TRANSP:TRANSPARENT',
      'BEGIN:VALARM',
      'TRIGGER:PT9H',
      'END:VALARM',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:2',
      'DTSTART:20270705T100000',
      'DURATION:PT90M',
      'SUMMARY:Floating time',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:3',
      'DTSTART:20270706T100000Z',
      'STATUS:CANCELLED',
      'SUMMARY:Gone',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n')
    const parsed = parseIcs(text, 'Europe/Paris', id)
    assert.equal(parsed.skipped, 1)
    const [holiday, floating] = parsed.events
    assert.isTrue(holiday.allDay)
    assert.isFalse(holiday.busy)
    assert.equal(holiday.endsAt, '2027-07-05T00:00:00.000Z')
    assert.deepEqual(holiday.reminders, [-540])
    assert.equal(floating.startsAt, '2027-07-05T08:00:00.000Z')
    assert.equal(floating.endsAt, '2027-07-05T09:30:00.000Z')
  })
})
