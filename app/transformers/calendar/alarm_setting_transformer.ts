import type AlarmSetting from '#models/calendar/alarm_setting'
import { BaseTransformer } from '@adonisjs/core/transformers'

export default class AlarmSettingTransformer extends BaseTransformer<AlarmSetting> {
  toObject() {
    const a = this.resource
    return {
      id: a.id,
      calendarId: a.calendarId,
      eventId: a.eventId,
      occurrenceStart: a.occurrenceStart,
      settings: a.settings,
      updatedAt: a.updatedAt.toUTC().toISO()!,
      deletedAt: a.deletedAt?.toUTC().toISO() ?? null,
    }
  }
}
