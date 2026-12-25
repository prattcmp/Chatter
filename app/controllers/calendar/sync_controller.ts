import { DateTime } from 'luxon'
import Calendar from '#models/calendar/calendar'
import CalendarShare from '#models/calendar/calendar_share'
import Event from '#models/calendar/event'
import AlarmSetting from '#models/calendar/alarm_setting'
import SubscriptionService from '#services/calendar/subscription_service'
import AlarmSettingTransformer from '#transformers/calendar/alarm_setting_transformer'
import AccessService, { type Access } from '#services/calendar/access_service'
import { sqlTime } from '#models/calendar/columns'
import CalendarTransformer from '#transformers/calendar/calendar_transformer'
import EventTransformer from '#transformers/calendar/event_transformer'
import SettingsTransformer from '#transformers/calendar/settings_transformer'
import InvitationTransformer from '#transformers/calendar/invitation_transformer'
import CalendarService from '#services/calendar/calendar_service'
import InvitationService from '#services/calendar/invitation_service'
import { syncValidator } from '#validators/calendar/event'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * What changed since the app last synced: calendars and events made, changed
 * or deleted (deleted ones carry deletedAt). Without `since`, everything that
 * isn't deleted. `calendarIds` lists every calendar the account can still
 * see, so the app drops ones no longer shared with it, and `invitations`
 * what others would like to share with it. The app keeps
 * `serverTime` and sends it back next time.
 */
export default class SyncController {
  async show({ auth, request, serialize }: HttpContext) {
    const user = auth.getUserOrFail()
    const { since, timeZone } = await request.validateUsing(syncValidator, { data: request.qs() })
    // Timestamps are kept to the second; look back a little so nothing saved
    // in the same second as the last sync is missed (the app dedupes).
    const serverTime = DateTime.utc()
    const after = since ? sqlTime(since.minus({ seconds: 2 })) : null

    const settings = await CalendarService.open(user, timeZone)
    const access = await AccessService.all(user)
    const ids = access.map((a) => a.calendar.id)
    // Subscribed calendars whose link hasn't been read lately get read in
    // the background; their changes come with a later sync.
    SubscriptionService.refreshStale(access.map((a) => a.calendar))

    const alarms = AlarmSetting.query().where('userId', user.id)
    if (after) alarms.where('updatedAt', '>=', after)
    else alarms.whereNull('deletedAt')

    // Own calendars deleted since then, so other devices drop them.
    const deletedOwn = after
      ? await Calendar.query()
          .where('userId', user.id)
          .whereNotNull('deletedAt')
          .where('updatedAt', '>=', after)
      : []
    const tombstones: Access[] = deletedOwn.map((calendar) => ({
      calendar,
      role: 'owner',
      share: null,
      owner: null,
    }))

    const events = Event.query()
    if (after) {
      // Calendars shared with this account since then come in whole.
      const recentShares = await CalendarShare.query()
        .where('userId', user.id)
        .where('acceptedAt', '>=', after)
      const newlyShared = recentShares.map((s) => s.calendarId)
      const ownedDeleted = tombstones.map((t) => t.calendar.id)
      events.where((q) => {
        q.where((changed) =>
          changed.whereIn('calendarId', [...ids, ...ownedDeleted]).where('updatedAt', '>=', after)
        )
        if (newlyShared.length) {
          q.orWhere((fresh) => fresh.whereIn('calendarId', newlyShared).whereNull('deletedAt'))
        }
      })
    } else {
      events.whereIn('calendarId', ids).whereNull('deletedAt')
    }

    return serialize({
      user: SettingsTransformer.transform({ user, settings }),
      calendars: CalendarTransformer.transform([...access, ...tombstones]),
      calendarIds: ids,
      events: EventTransformer.transform(await events),
      alarmSettings: AlarmSettingTransformer.transform(await alarms),
      invitations: InvitationTransformer.transform(await InvitationService.pending(user)),
      serverTime: serverTime.toISO()!,
      full: !after,
    })
  }
}
