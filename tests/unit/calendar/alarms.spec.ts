import { test } from '@japa/runner'
import { leadTimesSummary, resolveAlarm, soundFile } from '#shared/calendar/alarms'
import { normalizeCalendarUrl } from '#services/calendar/fetch_calendar'

test.group('Alarm settings', () => {
  test('subscribed calendars ring 5 minutes before, own ones as each event says, unless off', ({
    assert,
  }) => {
    const alarm = resolveAlarm({ reminders: [], allDay: false, subscribed: true })
    assert.deepEqual(alarm.leadTimes, [5])
    assert.isTrue(alarm.enabled)
    assert.equal(alarm.snooze, 0)
    assert.isFalse(alarm.customized)

    // An own calendar uses each event's reminders.
    assert.deepEqual(
      resolveAlarm({ reminders: [], allDay: false, subscribed: false }).leadTimes,
      []
    )
    assert.deepEqual(
      resolveAlarm({
        calendar: { leadTimes: [30] },
        reminders: [10, 0],
        allDay: false,
        subscribed: false,
      }).leadTimes,
      [10, 0]
    )
    assert.deepEqual(
      resolveAlarm({
        calendar: { leadTimes: [30] },
        reminders: [],
        allDay: false,
        subscribed: false,
      }).leadTimes,
      [30]
    )
    // All-day events ring only for reminders they ask for.
    assert.deepEqual(
      resolveAlarm({
        calendar: { leadTimes: [30] },
        reminders: [],
        allDay: true,
        subscribed: false,
      }).leadTimes,
      []
    )

    // Turning a calendar off silences every event in it.
    const secondAlarm = resolveAlarm({
      calendar: { enabled: false },
      series: { enabled: true },
      reminders: [10],
      allDay: false,
      subscribed: false,
    })
    assert.isFalse(secondAlarm.enabled)
  })

  test('an occurrence wins over its series, which wins over the calendar', ({ assert }) => {
    const calendar = { sound: 'chime' as const, volume: 'soft' as const, leadTimes: [5] }
    const series = { sound: 'glow' as const, leadTimes: [15, 5], label: 'Standup' }
    const occurrence = { enabled: false }
    const fromSeries = resolveAlarm({
      calendar,
      series,
      reminders: [],
      allDay: false,
      subscribed: true,
    })
    assert.equal(fromSeries.sound, 'glow')
    assert.equal(fromSeries.volume, 'soft')
    assert.deepEqual(fromSeries.leadTimes, [15, 5])
    assert.equal(fromSeries.label, 'Standup')
    assert.isTrue(fromSeries.customized)

    // As in CalAlarm, the occurrence's settings replace the series' whole.
    const one = resolveAlarm({
      calendar,
      series,
      occurrence,
      reminders: [],
      allDay: false,
      subscribed: true,
    })
    assert.isFalse(one.enabled)
    assert.equal(one.sound, 'chime')
    assert.isNull(one.label)
  })

  test('summaries and tone files', ({ assert }) => {
    assert.equal(leadTimesSummary([0, 15, 5]), '15 and 5 min before and at the start')
    assert.equal(leadTimesSummary([5]), '5 min before')
    assert.equal(leadTimesSummary([0]), 'at the start')
    assert.equal(leadTimesSummary([]), 'none')
    assert.equal(soundFile('chime', 'full', false), 'chime.wav')
    assert.equal(soundFile('chime', 'soft', true), 'chime-soft-escalating.caf')
    assert.isNull(soundFile('system', 'full', true))
  })
})

test.group('Subscription links', () => {
  test('webcal links become https, and other schemes are refused', ({ assert }) => {
    assert.equal(
      normalizeCalendarUrl(' webcal://example.com/cal.ics#x '),
      'https://example.com/cal.ics'
    )
    assert.throws(() => normalizeCalendarUrl('file:///etc/passwd'))
    assert.throws(() => normalizeCalendarUrl('ftp://example.com/a.ics'))
    assert.throws(() => normalizeCalendarUrl('https://user:pw@example.com/a.ics'))
    assert.throws(() => normalizeCalendarUrl('nope'))
  })
})
