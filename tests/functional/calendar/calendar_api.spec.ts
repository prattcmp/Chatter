/* eslint-disable @unicorn/no-await-expression-member -- reading replies inline keeps the tests short */
import { test } from '@japa/runner'
import { api } from '#tests/api'
import { resetDatabase } from '#tests/helpers'
import { signUp } from '#tests/calendar_helpers'
import { randomUUID } from 'node:crypto'

const weekly = (calendarId: string, id = randomUUID()) => ({
  id,
  calendarId,
  title: 'Standup',
  allDay: false,
  startsAt: '2027-03-01T14:00:00.000Z',
  endsAt: '2027-03-01T14:30:00.000Z',
  timeZone: 'America/New_York',
  rrule: 'FREQ=WEEKLY;BYDAY=MO',
  reminders: [10],
})

test.group('Calendar API', (group) => {
  group.each.setup(() => resetDatabase())

  test('a new account gets starter calendars and its time zone', async ({ client, assert }) => {
    const { calendars, user } = await signUp(client)
    assert.deepEqual(
      calendars.map((c) => [c.name, c.isDefault]),
      [
        ['Personal', true],
        ['Work', false],
      ]
    )
    const again = await api(client, user).get('/api/calendar/sync', { timeZone: 'Asia/Tokyo' })
    const { data } = again.body()
    assert.equal(data.user.timeZone, 'America/New_York')
    // Opening it again makes no more.
    assert.lengthOf(data.calendars, 2)
  })

  test('events need a sign-in', async ({ client }) => {
    const response = await client.get('/api/calendar/sync').header('Accept', 'application/json')
    response.assertStatus(401)
  })

  test('creating an event twice with the same id lands once', async ({ client, assert }) => {
    const { user, calendars } = await signUp(client)
    const body = weekly(calendars[0].id)
    await api(client, user).post('/api/calendar/events', body)
    const again = await api(client, user).post('/api/calendar/events', body)
    again.assertStatus(200)
    const sync = await api(client, user).get('/api/calendar/sync')
    assert.lengthOf(sync.body().data.events, 1)
  })

  test('another account cannot see or change my events', async ({ client }) => {
    const me = await signUp(client)
    const other = await signUp(client)
    const body = weekly(me.calendars[0].id)
    await api(client, me.user).post('/api/calendar/events', body)
    ;(await api(client, other.user).get(`/api/calendar/events/${body.id}`)).assertStatus(404)
    ;(
      await api(client, other.user).put(`/api/calendar/events/${body.id}`, {
        ...weekly(other.calendars[0].id),
        title: 'Mine now',
      })
    ).assertStatus(404)
    // Nor put events in my calendar.
    ;(
      await api(client, other.user).post('/api/calendar/events', weekly(me.calendars[0].id))
    ).assertStatus(422)
  })

  test('the range query expands a series', async ({ client, assert }) => {
    const { user, calendars } = await signUp(client)
    await api(client, user).post('/api/calendar/events', weekly(calendars[0].id))
    const response = await api(client, user).get('/api/calendar/events', {
      from: '2027-03-01T00:00:00Z',
      to: '2027-03-29T00:00:00Z',
      expand: 'true',
    })
    response.assertStatus(200)
    assert.deepEqual(
      response.body().occurrences.map((o: any) => o.startsAt),
      [
        '2027-03-01T14:00:00.000Z',
        '2027-03-08T14:00:00.000Z',
        '2027-03-15T13:00:00.000Z',
        '2027-03-22T13:00:00.000Z',
      ]
    )
  })

  test('editing one occurrence splits it off', async ({ client, assert }) => {
    const { user, calendars } = await signUp(client)
    const series = weekly(calendars[0].id)
    await api(client, user).post('/api/calendar/events', series)
    const newId = randomUUID()
    const response = await api(client, user).put(`/api/calendar/events/${series.id}`, {
      ...series,
      id: undefined,
      title: 'Standup (moved)',
      startsAt: '2027-03-08T15:00:00.000Z',
      endsAt: '2027-03-08T15:30:00.000Z',
      rrule: null,
      scope: 'this',
      occurrence: '2027-03-08T14:00:00.000Z',
      newId,
    })
    response.assertStatus(200)
    const [single, master] = response.body().data
    assert.equal(single.id, newId)
    assert.equal(single.recurringEventId, series.id)
    assert.deepEqual(master.exdates, ['2027-03-08T14:00:00.000Z'])

    const range = await api(client, user).get('/api/calendar/events', {
      from: '2027-03-01T00:00:00Z',
      to: '2027-03-15T00:00:00Z',
      expand: true,
    })
    assert.deepEqual(
      range.body().occurrences.map((o: any) => o.startsAt),
      ['2027-03-01T14:00:00.000Z', '2027-03-08T15:00:00.000Z']
    )
  })

  test('changing this and following splits the series', async ({ client, assert }) => {
    const { user, calendars } = await signUp(client)
    const series = weekly(calendars[0].id)
    await api(client, user).post('/api/calendar/events', series)
    const newId = randomUUID()
    const response = await api(client, user).put(`/api/calendar/events/${series.id}`, {
      ...series,
      id: undefined,
      title: 'Late standup',
      startsAt: '2027-03-15T14:00:00.000Z', // 10:00 EDT
      endsAt: '2027-03-15T14:30:00.000Z',
      scope: 'following',
      occurrence: '2027-03-15T13:00:00.000Z',
      newId,
    })
    response.assertStatus(200)
    const range = await api(client, user).get('/api/calendar/events', {
      from: '2027-03-01T00:00:00Z',
      to: '2027-03-29T00:00:00Z',
      expand: true,
    })
    assert.deepEqual(
      range.body().occurrences.map((o: any) => [o.startsAt, o.eventId === newId]),
      [
        ['2027-03-01T14:00:00.000Z', false],
        ['2027-03-08T14:00:00.000Z', false],
        ['2027-03-15T14:00:00.000Z', true],
        ['2027-03-22T14:00:00.000Z', true],
      ]
    )
  })

  test('moving the whole series from a later occurrence', async ({ client, assert }) => {
    const { user, calendars } = await signUp(client)
    const series = weekly(calendars[0].id)
    await api(client, user).post('/api/calendar/events', series)
    await client
      .put(`/api/calendar/events/${series.id}`)
      .loginAs(user)
      .withCsrfToken()
      .accept('json')
      .json({
        ...series,
        id: undefined,
        // The Mar 15 occurrence (9:00 EDT) moved to 9:30.
        startsAt: '2027-03-15T13:30:00.000Z',
        endsAt: '2027-03-15T14:00:00.000Z',
        scope: 'all',
        occurrence: '2027-03-15T13:00:00.000Z',
      })
      .then((r: any) => r.assertStatus(200))
    const event = await api(client, user).get(`/api/calendar/events/${series.id}`)
    // 9:30 EST on the first Monday.
    assert.equal(event.body().data.startsAt, '2027-03-01T14:30:00.000Z')
  })

  test('deleting one occurrence, then the following, then all', async ({ client, assert }) => {
    const { user, calendars } = await signUp(client)
    const series = weekly(calendars[0].id)
    await api(client, user).post('/api/calendar/events', series)
    const range = () =>
      client
        .get('/api/calendar/events')
        .loginAs(user)
        .withCsrfToken()
        .accept('json')
        .qs({ from: '2027-03-01T00:00:00Z', to: '2027-03-29T00:00:00Z', expand: true })
        .then((r: any) => r.body().occurrences.map((o: any) => o.startsAt.slice(0, 10)))

    await client
      .delete(`/api/calendar/events/${series.id}`)
      .loginAs(user)
      .withCsrfToken()
      .accept('json')
      .qs({ scope: 'this', occurrence: '2027-03-08T14:00:00.000Z' })
    assert.deepEqual(await range(), ['2027-03-01', '2027-03-15', '2027-03-22'])

    await client
      .delete(`/api/calendar/events/${series.id}`)
      .loginAs(user)
      .withCsrfToken()
      .accept('json')
      .qs({ scope: 'following', occurrence: '2027-03-22T13:00:00.000Z' })
    assert.deepEqual(await range(), ['2027-03-01', '2027-03-15'])

    const all = await api(client, user).delete(`/api/calendar/events/${series.id}`)
    assert.deepEqual(all.body().deleted, [series.id])
    assert.deepEqual(await range(), [])
  })

  test('sync since a time returns changes and deletes', async ({ client, assert }) => {
    const { user, calendars } = await signUp(client)
    const first = await api(client, user).get('/api/calendar/sync')
    const since = first.body().data.serverTime
    const event = weekly(calendars[1].id)
    await api(client, user).post('/api/calendar/events', event)
    await api(client, user).delete(`/api/calendar/calendars/${calendars[1].id}`)

    const changes = await api(client, user).get('/api/calendar/sync', { since })
    const body = changes.body().data
    assert.isFalse(body.full)
    assert.isNotNull(body.events.find((e: any) => e.id === event.id).deletedAt)
    assert.isNotNull(body.calendars.find((c: any) => c.id === calendars[1].id).deletedAt)
  })

  test('the last calendar cannot be deleted, and the default moves on', async ({
    client,
    assert,
  }) => {
    const { user, calendars } = await signUp(client)
    ;(await api(client, user).delete(`/api/calendar/calendars/${calendars[0].id}`)).assertStatus(
      204
    )
    const left = await api(client, user).get('/api/calendar/calendars')
    assert.isTrue(left.body().data[0].isDefault)
    ;(await api(client, user).delete(`/api/calendar/calendars/${calendars[1].id}`)).assertStatus(
      422
    )
  })

  test('search finds events by title, place or notes', async ({ client, assert }) => {
    const { user, calendars } = await signUp(client)
    await api(client, user).post('/api/calendar/events', {
      ...weekly(calendars[0].id),
      title: 'Dentist',
      location: 'Main St 100%',
      rrule: null,
    })
    await api(client, user).post('/api/calendar/events', weekly(calendars[0].id))
    const hits = await api(client, user).get('/api/calendar/events/search', { q: 'main 100%' })
    assert.deepEqual(
      hits.body().data.map((e: any) => e.title),
      ['Dentist']
    )
  })

  test('invalid events are refused', async ({ client }) => {
    const { user, calendars } = await signUp(client)
    const base = weekly(calendars[0].id)
    ;(
      await api(client, user).post('/api/calendar/events', {
        ...base,
        endsAt: '2027-03-01T13:00:00.000Z',
      })
    ).assertStatus(422)
    ;(
      await api(client, user).post('/api/calendar/events', { ...base, rrule: 'NOPE' })
    ).assertStatus(422)
    ;(
      await api(client, user).post('/api/calendar/events', { ...base, timeZone: 'Mars/Base' })
    ).assertStatus(422)
    ;(
      await api(client, user).post('/api/calendar/events', { ...base, allDay: true, rrule: null })
    ).assertStatus(422)
  })

  test('settings are kept, and checked', async ({ client, assert }) => {
    const { user } = await signUp(client)
    const change = (body: object) => api(client, user).patch('/api/calendar/settings', body)
    const saved = await change({ weekStart: 1, defaultReminder: null, timeZone: 'Europe/Paris' })
    saved.assertStatus(200)
    const sync = await api(client, user).get('/api/calendar/sync')
    assert.containsSubset(sync.body().data.user, {
      weekStart: 1,
      defaultReminder: null,
      timeZone: 'Europe/Paris',
      defaultDuration: 60,
    })
    ;(await change({ weekStart: 3 })).assertStatus(422)
    ;(await change({ timeZone: 'Mars/Olympus' })).assertStatus(422)
  })
})
