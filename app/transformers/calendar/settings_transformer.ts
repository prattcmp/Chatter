import type User from '#models/user'
import type CalendarSettings from '#models/calendar/calendar_settings'
import { BaseTransformer } from '@adonisjs/core/transformers'

/** Whose calendar it is, and how it works for them. */
export default class SettingsTransformer extends BaseTransformer<{
  user: User
  settings: CalendarSettings
}> {
  toObject() {
    const { user, settings } = this.resource
    return {
      id: user.id,
      timeZone: settings.timeZone,
      weekStart: settings.weekStart,
      defaultReminder: settings.defaultReminder,
      defaultDuration: settings.defaultDuration,
    }
  }
}
