import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import {
  buildRrule,
  describeRrule,
  endRuleBefore,
  expand,
  parseRrule,
  seriesEnd,
  validateRrule,
} from '#shared/calendar/recurrence'

const ms = (iso: string) => Date.parse(iso)

test.group('Recurrence', () => {
  test('a weekly 9:00 meeting stays at 9:00 across daylight saving', ({ assert }) => {
    // Mondays 9:00 in New York, from before the March 2027 change.
    const event = {
      id: 'e',
      startsAt: '2027-03-01T14:00:00.000Z', // 9:00 EST
      endsAt: '2027-03-01T15:00:00.000Z',
      allDay: false,
      timeZone: 'America/New_York',
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
      exdates: [],
    }
    const occurrences = expand(event, ms('2027-03-01T00:00:00Z'), ms('2027-03-23T00:00:00Z'))
    const local = occurrences.map((o) =>
      DateTime.fromMillis(o.start, { zone: 'America/New_York' }).toFormat('yyyy-MM-dd HH:mm')
    )
    assert.deepEqual(local, [
      '2027-03-01 09:00',
      '2027-03-08 09:00',
      '2027-03-15 09:00',
      '2027-03-22 09:00',
    ])
    // After the change the instant is an hour earlier in UTC.
    assert.equal(new Date(occurrences[2].start).toISOString(), '2027-03-15T13:00:00.000Z')
  })

  test('skipped occurrences are left out; multi-day events overlap every day they cover', ({
    assert,
  }) => {
    const event = {
      id: 'e',
      startsAt: '2027-01-01T10:00:00.000Z',
      endsAt: '2027-01-01T11:00:00.000Z',
      allDay: false,
      timeZone: 'UTC',
      rrule: 'FREQ=DAILY;COUNT=5',
      exdates: ['2027-01-03T10:00:00.000Z'],
    }
    const days = expand(event, ms('2027-01-01T00:00:00Z'), ms('2027-02-01T00:00:00Z')).map((o) =>
      new Date(o.start).getUTCDate()
    )
    assert.deepEqual(days, [1, 2, 4, 5])

    // Multi-day events overlap every day they cover.
    const secondEvent = {
      id: 'e',
      startsAt: '2027-01-01T00:00:00.000Z',
      endsAt: '2027-01-04T00:00:00.000Z',
      allDay: true,
      timeZone: 'UTC',
      rrule: null,
      exdates: [],
    }
    assert.lengthOf(expand(secondEvent, ms('2027-01-03T00:00:00Z'), ms('2027-01-04T00:00:00Z')), 1)
    assert.lengthOf(expand(secondEvent, ms('2027-01-04T00:00:00Z'), ms('2027-01-05T00:00:00Z')), 0)
  })

  test('monthly on the last Friday', ({ assert }) => {
    const start = DateTime.fromISO('2027-01-29T12:00', { zone: 'UTC' })
    const rule = buildRrule(
      {
        freq: 'MONTHLY',
        interval: 1,
        byDay: [],
        monthlyBy: 'weekday',
        end: 'count',
        until: null,
        count: 3,
      },
      start
    )
    assert.equal(rule, 'FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1;COUNT=3')
    const event = {
      id: 'e',
      startsAt: start.toUTC().toISO()!,
      endsAt: start.plus({ hours: 1 }).toUTC().toISO()!,
      allDay: false,
      timeZone: 'UTC',
      rrule: rule,
      exdates: [],
    }
    const dates = expand(event, ms('2027-01-01T00:00:00Z'), ms('2028-01-01T00:00:00Z')).map((o) =>
      new Date(o.start).toISOString().slice(0, 10)
    )
    assert.deepEqual(dates, ['2027-01-29', '2027-02-26', '2027-03-26'])
    assert.equal(seriesEnd(event), '2027-03-26T13:00:00.000Z')
    assert.equal(describeRrule(rule, start), 'Monthly on the last Friday, 3 times')
  })

  test('rules round-trip through the editor options, and end before an occurrence', ({
    assert,
  }) => {
    const start = DateTime.fromISO('2027-01-04T09:00', { zone: 'UTC' })
    const rule = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20270301T235959Z'
    const options = parseRrule(rule, start)
    assert.deepEqual(options.byDay, ['MO', 'WE'])
    assert.equal(options.until, '2027-03-01')
    assert.equal(buildRrule(options, start), rule)
    assert.equal(
      describeRrule(rule, start),
      'Every 2 weeks on Monday and Wednesday, until Mar 1, 2027'
    )

    // Ending a rule before an occurrence.
    const ended = endRuleBefore(
      'FREQ=DAILY;COUNT=10',
      DateTime.fromISO('2027-01-05T09:00', { zone: 'utc' })
    )
    assert.equal(ended, 'FREQ=DAILY;UNTIL=20270105T085959Z')
    assert.isNull(validateRrule(ended))
    assert.isNotNull(validateRrule('NOPE'))
  })
})
