import { api } from '#tests/api'
import { randomUUID } from 'node:crypto'
import User from '#models/user'

/** Signs someone in and opens their Calendar tab for the first time. */
export async function signUp(client: any, email: string | null = `${randomUUID()}@example.com`) {
  const user = await User.create({ fullName: 'Ada Lovelace', email })
  const sync = await api(client, user).get('/api/calendar/sync', { timeZone: 'America/New_York' })
  sync.assertStatus(200)
  return { user, email, calendars: sync.body().data.calendars as any[] }
}

/** Offers `calendar` to someone, and has them say yes. */
export async function share(
  client: any,
  owner: { user: User },
  guest: { user: User; email: string | null },
  calendar: { id: string },
  role: 'view' | 'edit'
) {
  const offered = await api(client, owner.user).post(
    `/api/calendar/calendars/${calendar.id}/shares`,
    { email: guest.email, role }
  )
  offered.assertStatus(201)
  const { id } = offered.body().data
  const accepted = await api(client, guest.user).post(`/api/calendar/invitations/${id}/accept`)
  accepted.assertStatus(204)
  return offered.body().data as { id: number }
}
