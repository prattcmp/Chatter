import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { parseQuickAdd } from '#shared/calendar/quick_add'

// Wednesday, March 3, 2027, 10:15 in New York.
const now = DateTime.fromISO('2027-03-03T10:15', { zone: 'America/New_York' })
const fmt = (d: DateTime) => d.toFormat('ccc yyyy-MM-dd HH:mm')

test.group('Quick add', () => {
  const cases: [
    string,
    Partial<{
      title: string
      start: string
      end: string
      allDay: boolean
      location: string | null
      rrule: string | null
    }>,
  ][] = [
    [
      'Lunch with Sam tomorrow at noon',
      { title: 'Lunch with Sam', start: 'Thu 2027-03-04 12:00', end: 'Thu 2027-03-04 13:00' },
    ],
    [
      'Dentist friday 3:30pm for 45 min at Main Street Dental',
      {
        title: 'Dentist',
        start: 'Fri 2027-03-05 15:30',
        end: 'Fri 2027-03-05 16:15',
        location: 'Main Street Dental',
      },
    ],
    [
      'Team offsite Mar 10-12',
      {
        title: 'Team offsite',
        start: 'Wed 2027-03-10 00:00',
        end: 'Sat 2027-03-13 00:00',
        allDay: true,
      },
    ],
    [
      'Gym every monday 7am',
      { title: 'Gym', start: 'Mon 2027-03-08 07:00', rrule: 'FREQ=WEEKLY;BYDAY=MO' },
    ],
    ['Call 3-4pm', { title: 'Call', start: 'Wed 2027-03-03 15:00', end: 'Wed 2027-03-03 16:00' }],
    [
      'Standup weekdays at 9:30',
      {
        title: 'Standup',
        start: 'Wed 2027-03-03 09:30',
        rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
      },
    ],
    ['Breakfast at 8am', { title: 'Breakfast', start: 'Thu 2027-03-04 08:00' }],
    [
      'Mom birthday 14 April yearly',
      { title: 'Mom birthday', start: 'Wed 2027-04-14 00:00', allDay: true, rrule: 'FREQ=YEARLY' },
    ],
    ['Flight 1/2 at 6am', { title: 'Flight', start: 'Sun 2028-01-02 06:00' }],
    ['Write report', { title: 'Write report', start: 'Wed 2027-03-03 10:30' }],
    [
      'Dinner tonight in Brooklyn',
      { title: 'Dinner', start: 'Wed 2027-03-03 19:00', location: 'Brooklyn' },
    ],
  ]
  for (const [input, expected] of cases) {
    test(input, ({ assert }) => {
      const r = parseQuickAdd(input, now)
      const got = {
        title: r.title,
        start: fmt(r.start),
        end: fmt(r.end),
        allDay: r.allDay,
        location: r.location,
        rrule: r.rrule,
      }
      for (const [key, value] of Object.entries(expected)) {
        assert.equal((got as any)[key], value, `${key} of "${input}"`)
      }
    })
  }
})
