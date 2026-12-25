/**
 * The Calendar tab's pages. They show this device's copy of the calendar
 * (lib/store.ts), which syncs on its own, so they never wait for the server
 * except on the very first visit.
 */
import type { RouteRecordRaw } from 'vue-router'
import { VIEWS } from '~/calendar/lib/views'

const openCalendar = () => import('~/calendar/lib/start').then(({ ready }) => ready())

export const calendarRoutes: RouteRecordRaw[] = [
  {
    // /calendar/week/2027-03-01: the view and the day it shows.
    path: `/calendar/:view(${VIEWS.join('|')})?/:date(\\d{4}-\\d{2}-\\d{2})?`,
    name: 'calendar',
    component: () => import('~/calendar/pages/calendar.vue'),
    meta: { own: true },
    beforeEnter: openCalendar,
  },
  {
    path: '/calendar/search',
    name: 'calendar-search',
    component: () => import('~/calendar/pages/search.vue'),
    meta: { own: true },
    beforeEnter: openCalendar,
  },
  {
    path: '/settings/calendar/:tab(general|alarms)?',
    component: () => import('~/calendar/pages/settings.vue'),
    meta: { own: true },
    beforeEnter: openCalendar,
  },
]
