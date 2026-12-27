/* eslint-disable @unicorn/no-await-expression-member -- reading replies inline keeps the tests short */
import { test } from '@japa/runner'
import { api } from '#tests/api'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import { sqlTime } from '#services/database'
import { resetDatabase } from '#tests/helpers'
import { share, signUp } from '#tests/calendar_helpers'
import { randomUUID } from 'node:crypto'

const event = (calendarId: string, extra: object = {}) => ({
  id: randomUUID(),
  calendarId,
  title: 'Dinner',
  allDay: false,
  startsAt: '2027-03-01T23:00:00.000Z',
  endsAt: '2027-03-02T00:00:00.000Z',
  timeZone: 'UTC',
  ...extra,
})

test.group('Sharing, feeds and import', (group) => {
  group.each.setup(() => resetDatabase())

  test('a calendar shared to view can be seen but not changed', async ({ client, assert }) => {
    const owner = await signUp(client)
    const guest = await signUp(client)
    const calendar = owner.calendars[0]
    const dinner = event(calendar.id)
    await api(client, owner.user).post('/api/calendar/events', dinner)
    await share(client, owner, guest, calendar, 'view')

    const sync = (await api(client, guest.user).get('/api/calendar/sync')).body().data
    const shared = sync.calendars.find((c: any) => c.id === calendar.id)
    assert.equal(shared.role, 'view')
    assert.equal(shared.owner.email, owner.email)
    assert.include(sync.calendarIds, calendar.id)
    assert.include(
      sync.events.map((e: any) => e.id),
      dinner.id
    )

    ;(
      await api(client, guest.user).put(`/api/calendar/events/${dinner.id}`, {
        ...dinner,
        id: undefined,
        title: 'Mine',
      })
    ).assertStatus(403)
    ;(await api(client, guest.user).post('/api/calendar/events', event(calendar.id))).assertStatus(
      403
    )
    ;(
      await api(client, guest.user).patch(`/api/calendar/calendars/${calendar.id}`, {
        name: 'Renamed',
      })
    ).assertStatus(403)
    // Their own color and visibility are fine.
    const mine = await api(client, guest.user).patch(`/api/calendar/calendars/${calendar.id}`, {
      color: '#e0685c',
      isVisible: false,
    })
    assert.equal(mine.body().data.color, '#e0685c')
    const ownerView = (await api(client, owner.user).get('/api/calendar/calendars')).body().data
    assert.equal(ownerView[0].color, calendar.color)
  })

  test('edit access lets them add and change events', async ({ client, assert }) => {
    const owner = await signUp(client)
    const guest = await signUp(client)
    const calendar = owner.calendars[1]
    await share(client, owner, guest, calendar, 'edit')
    const lunch = event(calendar.id, { title: 'Lunch' })
    ;(await api(client, guest.user).post('/api/calendar/events', lunch)).assertStatus(201)
    const seen = (await api(client, owner.user).get(`/api/calendar/events/${lunch.id}`)).body().data
    assert.equal(seen.title, 'Lunch')
  })

  test('an offered calendar shows nothing until they accept', async ({ client, assert }) => {
    const owner = await signUp(client)
    const calendar = owner.calendars[0]
    const dinner = event(calendar.id)
    await api(client, owner.user).post('/api/calendar/events', dinner)
    const offer = (email: string) =>
      api(client, owner.user).post(`/api/calendar/calendars/${calendar.id}/shares`, {
        email,
        role: 'view',
      })
    const guest = await signUp(client)
    const known = await offer(guest.email!.toUpperCase())
    const unknown = await offer('nobody@example.com')
    // The replies don't tell which address has an account.
    assert.deepEqual(Object.keys(known.body().data), Object.keys(unknown.body().data))
    assert.equal(known.status(), unknown.status())

    const sync = async () =>
      (await api(client, guest.user).get('/api/calendar/sync')).body().data as any
    const before = await sync()
    assert.notInclude(before.calendarIds, calendar.id)
    assert.lengthOf(before.events, 0)
    assert.lengthOf(before.invitations, 1)
    assert.containsSubset(before.invitations[0], {
      role: 'view',
      calendar: { name: calendar.name },
      owner: { email: owner.email },
    })
    ;(await api(client, guest.user).get(`/api/calendar/events/${dinner.id}`)).assertStatus(404)

    // Nobody else can take it.
    const other = await signUp(client)
    const accept = (user: any) =>
      api(client, user).post(`/api/calendar/invitations/${before.invitations[0].id}/accept`)
    ;(await accept(other.user)).assertStatus(404)
    ;(await accept(guest.user)).assertStatus(204)
    const after = await sync()
    assert.include(after.calendarIds, calendar.id)
    assert.lengthOf(after.events, 1)
    assert.lengthOf(after.invitations, 0)
  })

  test('declining an offered calendar removes it', async ({ client, assert }) => {
    const owner = await signUp(client)
    const guest = await signUp(client)
    const calendar = owner.calendars[0]
    const offered = await api(client, owner.user).post(
      `/api/calendar/calendars/${calendar.id}/shares`,
      { email: guest.email, role: 'edit' }
    )
    const declined = await api(client, guest.user).delete(
      `/api/calendar/invitations/${offered.body().data.id}`
    )
    declined.assertStatus(204)
    const sync = await api(client, guest.user).get('/api/calendar/sync')
    assert.lengthOf(sync.body().data.invitations, 0)
    const shares = await api(client, owner.user).get(
      `/api/calendar/calendars/${calendar.id}/shares`
    )
    assert.lengthOf(shares.body().data, 0)
  })

  test('someone who signs up later finds what was shared with them', async ({ client, assert }) => {
    const owner = await signUp(client)
    const email = `${randomUUID()}@example.com`
    await api(client, owner.user).post(`/api/calendar/calendars/${owner.calendars[0].id}/shares`, {
      email,
      role: 'view',
    })
    const later = await signUp(client, email)
    const sync = await api(client, later.user).get('/api/calendar/sync')
    assert.lengthOf(sync.body().data.invitations, 1)
  })

  test('an account without an email has no invitations', async ({ client, assert }) => {
    const user = await User.create({ fullName: 'Ada Lovelace', phone: '+15551230000' })
    const sync = await api(client, user).get('/api/calendar/sync')
    sync.assertStatus(200)
    assert.deepEqual(sync.body().data.invitations, [])
  })

  test('removing a share drops the calendar on their next sync', async ({ client, assert }) => {
    const owner = await signUp(client)
    const guest = await signUp(client)
    const calendar = owner.calendars[0]
    const { id } = await share(client, owner, guest, calendar, 'view')
    const first = (await api(client, guest.user).get('/api/calendar/sync')).body().data
    await api(client, owner.user).delete(`/api/calendar/calendars/${calendar.id}/shares/${id}`)
    const next = (
      await api(client, guest.user).get('/api/calendar/sync', { since: first.serverTime })
    ).body().data
    assert.notInclude(next.calendarIds, calendar.id)
    ;(
      await api(client, guest.user).get(`/api/calendar/calendars/${calendar.id}/shares`)
    ).assertStatus(404)
  })

  test('a calendar shared later comes in whole on the next sync', async ({ client, assert }) => {
    const owner = await signUp(client)
    const guest = await signUp(client)
    const calendar = owner.calendars[0]
    const old = event(calendar.id)
    await api(client, owner.user).post('/api/calendar/events', old)
    const first = (await api(client, guest.user).get('/api/calendar/sync')).body().data
    // Made well before the last sync, so only the sharing is new.
    await db
      .from('calendar_events')
      .update({ updated_at: sqlTime(DateTime.utc().minus({ minutes: 1 })) })
    await share(client, owner, guest, calendar, 'view')
    const next = (
      await api(client, guest.user).get('/api/calendar/sync', { since: first.serverTime })
    ).body().data
    assert.include(
      next.events.map((e: any) => e.id),
      old.id
    )
  })

  test('the private address serves the calendar as .ics until reset', async ({
    client,
    assert,
  }) => {
    const owner = await signUp(client)
    const calendar = owner.calendars[0]
    await api(client, owner.user).post(
      '/api/calendar/events',
      event(calendar.id, { rrule: 'FREQ=DAILY;COUNT=3', reminders: [15] })
    )
    const { url } = (
      await api(client, owner.user).post(`/api/calendar/calendars/${calendar.id}/feed`)
    ).body().data
    const path = new URL(url).pathname
    const feed = await client.get(path)
    feed.assertStatus(200)
    assert.include(feed.text(), 'SUMMARY:Dinner')
    assert.include(feed.text(), 'RRULE:FREQ=DAILY;COUNT=3')
    await api(client, owner.user).post(`/api/calendar/calendars/${calendar.id}/feed`)
    ;(await client.get(path)).assertStatus(404)
  })

  test('importing many events at once, twice, adds them once', async ({ client, assert }) => {
    const owner = await signUp(client)
    const calendar = owner.calendars[0]
    const events = [
      event(calendar.id, { recurringEventId: null, originalStartsAt: null }),
      event(calendar.id, {
        title: 'Brunch',
        allDay: true,
        startsAt: '2027-03-06T00:00:00.000Z',
        endsAt: '2027-03-07T00:00:00.000Z',
      }),
    ]
    const body = { calendarId: calendar.id, events }
    assert.lengthOf(
      (await api(client, owner.user).post('/api/calendar/events/import', body)).body().data,
      2
    )
    assert.lengthOf(
      (await api(client, owner.user).post('/api/calendar/events/import', body)).body().data,
      0
    )
  })

  test('links must be web addresses', async ({ client }) => {
    const owner = await signUp(client)
    const calendar = owner.calendars[0]
    ;(
      await api(client, owner.user).post(
        '/api/calendar/events',
        event(calendar.id, { url: 'javascript:alert(1)' })
      )
    ).assertStatus(422)
    ;(
      await api(client, owner.user).post(
        '/api/calendar/events',
        event(calendar.id, { url: 'https://zoom.us/j/123', busy: false })
      )
    ).assertStatus(201)
  })
})
