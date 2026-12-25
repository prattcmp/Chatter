/*
|--------------------------------------------------------------------------
| Routes of the Calendar tab
|--------------------------------------------------------------------------
|
| Its data is JSON under /api/calendar, for the website and the apps alike.
| The pages are the app's own (frontend/calendar/routes.ts): the server is
| only asked for one while signed out, so signing in can come back to it.
|
*/

import { middleware } from '#start/kernel'
import { calendarFeedThrottle, calendarLinkThrottle, calendarShareThrottle } from '#start/limiter'
import { controllers } from '#generated/controllers'
import router from '@adonisjs/core/services/router'

router
  .group(() => {
    router.get('calendar', () => ({})).as('calendar')
    router.get('calendar/*', () => ({})).as('calendar.page')
    router.get('settings/calendar', () => ({})).as('calendar.settings')
    router.get('settings/calendar/:tab', () => ({})).as('calendar.settings.tab')

    router
      .group(() => {
        router.get('sync', [controllers.calendar.Sync, 'show']).as('sync')
        router.patch('settings', [controllers.calendar.Settings, 'update']).as('settings.update')

        router.get('calendars', [controllers.calendar.Calendars, 'index']).as('calendars.index')
        router
          .post('calendars', [controllers.calendar.Calendars, 'store'])
          .as('calendars.store')
          .use(calendarLinkThrottle)
        router
          .patch('calendars/:id', [controllers.calendar.Calendars, 'update'])
          .as('calendars.update')
        router
          .delete('calendars/:id', [controllers.calendar.Calendars, 'destroy'])
          .as('calendars.destroy')
        router
          .get('calendars/:id/shares', [controllers.calendar.Calendars, 'shares'])
          .as('calendars.shares')
        router
          .post('calendars/:id/shares', [controllers.calendar.Calendars, 'share'])
          .as('calendars.share')
          .use(calendarShareThrottle)
        router
          .patch('calendars/:id/shares/:shareId', [controllers.calendar.Calendars, 'updateShare'])
          .as('calendars.update_share')
        router
          .delete('calendars/:id/shares/:shareId', [controllers.calendar.Calendars, 'unshare'])
          .as('calendars.unshare')
        router
          .post('calendars/:id/feed', [controllers.calendar.Calendars, 'createFeed'])
          .as('calendars.create_feed')
        router
          .delete('calendars/:id/feed', [controllers.calendar.Calendars, 'deleteFeed'])
          .as('calendars.delete_feed')
        router
          .post('calendars/:id/refresh', [controllers.calendar.Calendars, 'refresh'])
          .as('calendars.refresh')
          .use(calendarLinkThrottle)

        // Calendars others share with your email address, until you say yes or no.
        router
          .post('invitations/:id/accept', [controllers.calendar.Invitations, 'accept'])
          .as('invitations.accept')
        router
          .delete('invitations/:id', [controllers.calendar.Invitations, 'decline'])
          .as('invitations.decline')

        router
          .put('alarm-settings/:id', [controllers.calendar.AlarmSettings, 'upsert'])
          .as('alarm_settings.upsert')
        router
          .delete('alarm-settings/:id', [controllers.calendar.AlarmSettings, 'destroy'])
          .as('alarm_settings.destroy')

        router.get('events/search', [controllers.calendar.Events, 'search']).as('events.search')
        router.get('events', [controllers.calendar.Events, 'index']).as('events.index')
        router.post('events', [controllers.calendar.Events, 'store']).as('events.store')
        router.post('events/import', [controllers.calendar.Events, 'import']).as('events.import')
        router.get('events/:id', [controllers.calendar.Events, 'show']).as('events.show')
        router.put('events/:id', [controllers.calendar.Events, 'update']).as('events.update')
        router.delete('events/:id', [controllers.calendar.Events, 'destroy']).as('events.destroy')
      })
      .prefix('api/calendar')
      .as('calendar')
  })
  .use(middleware.auth())

// Public, but only with the calendar's secret token: for other calendar apps.
router
  .get('api/calendar/feeds/:token', [controllers.calendar.Feeds, 'show'])
  .as('calendar.feeds.show')
  .use(calendarFeedThrottle)
