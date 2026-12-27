/* eslint-disable @unicorn/no-await-expression-member -- reading replies inline keeps the tests short */
import { test } from '@japa/runner'
import { api } from '#tests/api'
import { resetDatabase } from '#tests/helpers'
import { share, signUp } from '#tests/calendar_helpers'
import { randomUUID } from 'node:crypto'
import SubscriptionService from '#services/calendar/subscription_service'
import { FetchError } from '#services/calendar/fetch_calendar'

const feed = (events: string) => `BEGIN:VCALENDAR
VERSION:2.0
X-WR-CALNAME:Team
${events}
END:VCALENDAR`

const standup = `BEGIN:VEVENT
UID:standup@example.com
SUMMARY:Standup
DTSTART:20270301T140000Z
DTEND:20270301T141500Z
RRULE:FREQ=DAILY;COUNT=10
BEGIN:VALARM
TRIGGER:-PT30M
ACTION:DISPLAY
END:VALARM
END:VEVENT`

const moved = `BEGIN:VEVENT
UID:standup@example.com
RECURRENCE-ID:20270303T140000Z
SUMMARY:Standup (moved)
DTSTART:20270303T150000Z
DTEND:20270303T151500Z
END:VEVENT`

const review = `BEGIN:VEVENT
UID:review@example.com
SUMMARY:Review
DTSTART:20270305T180000Z
DTEND:20270305T190000Z
END:VEVENT`

test.group('Subscribed calendars and alarm settings', (group) => {
  const original = SubscriptionService.fetchText
  let served = ''
  group.each.setup(() => {
    SubscriptionService.fetchText = async (link: string) => {
      if (link.includes('broken'))
        throw new FetchError('The calendar’s server returned an error (HTTP 500).')
      return served
    }
    return resetDatabase()
  })
  group.teardown(() => {
    SubscriptionService.fetchText = original
  })

  test('subscribing reads the link, and its events are read-only', async ({ client, assert }) => {
    const me = await signUp(client)
    served = feed([standup, moved, review].join('\n'))
    const created = await api(client, me.user).post('/api/calendar/calendars', {
      name: 'Team',
      color: '#3366ff',
      sourceUrl: 'webcal://calendar.example.com/team.ics',
    })
    created.assertStatus(201)
    const calendar = created.body().data
    assert.isTrue(calendar.subscribed)
    assert.equal(calendar.sourceUrl, 'https://calendar.example.com/team.ics')
    assert.isNull(calendar.fetchError)
    assert.isString(calendar.fetchedAt)

    const sync = (await api(client, me.user).get('/api/calendar/sync')).body().data
    const events = sync.events.filter((e: any) => e.calendarId === calendar.id)
    assert.lengthOf(events, 3)
    const series = events.find((e: any) => e.title === 'Standup')
    const exception = events.find((e: any) => e.title === 'Standup (moved)')
    assert.equal(exception.recurringEventId, series.id)
    assert.include(series.exdates, '2027-03-03T14:00:00.000Z')
    // Alarms in the feed are left out; the calendar's alarm settings decide.
    assert.deepEqual(series.reminders, [])

    ;(
      await api(client, me.user).put(`/api/calendar/events/${series.id}`, {
        ...series,
        id: undefined,
        title: 'Mine',
        scope: 'all',
      })
    ).assertStatus(403)
    ;(
      await api(client, me.user).post('/api/calendar/events', {
        id: randomUUID(),
        calendarId: calendar.id,
        title: 'Lunch',
        allDay: false,
        startsAt: '2027-03-01T12:00:00Z',
        endsAt: '2027-03-01T13:00:00Z',
        timeZone: 'UTC',
      })
    ).assertStatus(403)
    // It can't be the default calendar either.
    ;(
      await api(client, me.user).patch(`/api/calendar/calendars/${calendar.id}`, {
        isDefault: true,
      })
    ).assertStatus(422)
  })

  test('refreshing keeps ids, picks up changes and drops removed events', async ({
    client,
    assert,
  }) => {
    const me = await signUp(client)
    served = feed([standup, review].join('\n'))
    const calendar = (
      await api(client, me.user).post('/api/calendar/calendars', {
        name: 'Team',
        color: '#3366ff',
        sourceUrl: 'https://calendar.example.com/a.ics',
      })
    ).body().data
    const first = (await api(client, me.user).get('/api/calendar/sync')).body().data
    const before = first.events.filter((e: any) => e.calendarId === calendar.id)

    served = feed([standup.replace('SUMMARY:Standup', 'SUMMARY:Daily standup')].join('\n'))
    ;(
      await api(client, me.user).post(`/api/calendar/calendars/${calendar.id}/refresh`)
    ).assertStatus(200)
    const after = (
      await api(client, me.user).get(
        `/api/calendar/sync?since=${encodeURIComponent(first.serverTime)}`
      )
    ).body().data.events
    const renamed = after.find((e: any) => e.title === 'Daily standup')
    assert.equal(renamed.id, before.find((e: any) => e.title === 'Standup').id)
    const gone = after.find((e: any) => e.id === before.find((x: any) => x.title === 'Review').id)
    assert.isString(gone.deletedAt)
  })

  test("a link that can't be read says why", async ({ client, assert }) => {
    const me = await signUp(client)
    const calendar = (
      await api(client, me.user).post('/api/calendar/calendars', {
        name: 'Broken',
        color: '#3366ff',
        sourceUrl: 'https://broken.example.com/x.ics',
      })
    ).body().data
    assert.match(calendar.fetchError, /HTTP 500/)
    ;(
      await api(client, me.user).post('/api/calendar/calendars', {
        name: 'Bad',
        color: '#3366ff',
        sourceUrl: 'file:///etc/passwd',
      })
    ).assertStatus(422)
  })

  test('alarm settings are per account and sync', async ({ client, assert }) => {
    const owner = await signUp(client)
    const guest = await signUp(client)
    const calendar = owner.calendars[0]
    await share(client, owner, guest, calendar, 'view')

    const first = (await api(client, guest.user).get('/api/calendar/sync')).body().data
    const id = randomUUID()
    const saved = await api(client, guest.user).put(`/api/calendar/alarm-settings/${id}`, {
      calendarId: calendar.id,
      settings: { leadTimes: [15, 5], sound: 'glow', volume: 'soft', snooze: 5 },
    })
    saved.assertStatus(200)
    assert.deepEqual(saved.body().data.settings.leadTimes, [15, 5])

    // A second save for the same calendar (another device) replaces it.
    const other = randomUUID()
    ;(
      await api(client, guest.user).put(`/api/calendar/alarm-settings/${other}`, {
        calendarId: calendar.id,
        settings: { enabled: false },
      })
    ).assertStatus(200)
    const changes = (
      await api(client, guest.user).get(
        `/api/calendar/sync?since=${encodeURIComponent(first.serverTime)}`
      )
    ).body().data.alarmSettings
    assert.isString(changes.find((a: any) => a.id === id).deletedAt)
    assert.isNull(changes.find((a: any) => a.id === other).deletedAt)

    // The owner doesn't get the guest's settings, and can't change them.
    const ownerSync = (await api(client, owner.user).get('/api/calendar/sync')).body().data
    assert.lengthOf(ownerSync.alarmSettings, 0)
    ;(
      await api(client, owner.user).put(`/api/calendar/alarm-settings/${other}`, {
        calendarId: calendar.id,
        settings: {},
      })
    ).assertStatus(409)

    // Bad values and calendars the account can't see are refused.
    ;(
      await api(client, guest.user).put(`/api/calendar/alarm-settings/${randomUUID()}`, {
        calendarId: calendar.id,
        settings: { sound: 'siren', snooze: 7 },
      })
    ).assertStatus(422)
    const stranger = await signUp(client)
    ;(
      await api(client, stranger.user).put(`/api/calendar/alarm-settings/${randomUUID()}`, {
        calendarId: calendar.id,
        settings: {},
      })
    ).assertStatus(404)

    ;(await api(client, guest.user).delete(`/api/calendar/alarm-settings/${other}`)).assertStatus(
      204
    )
    const latest = (await api(client, guest.user).get('/api/calendar/sync')).body().data
    assert.lengthOf(latest.alarmSettings, 0)
  })
})
