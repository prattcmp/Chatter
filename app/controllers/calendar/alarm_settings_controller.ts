import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import { Exception } from '@adonisjs/core/exceptions'
import AlarmSetting from '#models/calendar/alarm_setting'
import AccessService from '#services/calendar/access_service'
import AlarmSettingTransformer from '#transformers/calendar/alarm_setting_transformer'
import { alarmSettingValidator } from '#validators/calendar/calendar'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * An account's own alarm settings (shared/alarms.ts): for a calendar it can
 * see, for one of its events or series, or for one occurrence. They sync to
 * the account's other devices with /sync.
 */
export default class AlarmSettingsController {
  /** Saves settings by the id the app made (a retry saves them again). */
  async upsert({ auth, params, request, serialize }: HttpContext) {
    const user = auth.getUserOrFail()
    const data = await request.validateUsing(alarmSettingValidator)
    await AccessService.calendar(user, data.calendarId, 'view')
    if (data.occurrenceStart && !data.eventId) {
      throw new Exception('An occurrence needs its event', { status: 422, code: 'E_INVALID' })
    }
    if (data.occurrenceStart && !DateTime.fromISO(data.occurrenceStart).isValid) {
      throw new Exception('occurrenceStart must be an ISO date-time', {
        status: 422,
        code: 'E_INVALID',
      })
    }

    const saved = await db.transaction(async (trx) => {
      const found = await AlarmSetting.find(params.id, { client: trx })
      if (found && found.userId !== user.id) {
        throw new Exception('That id is taken', { status: 409, code: 'E_CONFLICT' })
      }
      // One set of settings per thing: a newer one replaces an older one
      // (two devices that both changed it while offline).
      const others = await AlarmSetting.query({ client: trx })
        .where('userId', user.id)
        .where('calendarId', data.calendarId)
        .whereNull('deletedAt')
        .whereNot('id', params.id)
        .where((q) => (data.eventId ? q.where('eventId', data.eventId) : q.whereNull('eventId')))
        .where((q) =>
          data.occurrenceStart
            ? q.where('occurrenceStart', data.occurrenceStart)
            : q.whereNull('occurrenceStart')
        )
      for (const other of others) {
        other.deletedAt = DateTime.utc()
        await other.useTransaction(trx).save()
      }
      const setting = found ?? new AlarmSetting()
      setting.merge({
        id: params.id,
        userId: user.id,
        calendarId: data.calendarId,
        eventId: data.eventId ?? null,
        occurrenceStart: data.occurrenceStart ?? null,
        settings: data.settings,
        deletedAt: null,
      })
      await setting.useTransaction(trx).save()
      return setting
    })
    return serialize(AlarmSettingTransformer.transform(saved))
  }

  /** Goes back to the calendar's (or the series') settings. */
  async destroy({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const setting = await AlarmSetting.query()
      .where('id', params.id)
      .where('userId', user.id)
      .first()
    if (setting && !setting.deletedAt) {
      setting.deletedAt = DateTime.utc()
      await setting.save()
    }
    return response.noContent()
  }
}
