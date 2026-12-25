import vine from '@vinejs/vine'
import { alarmSettings, color, timeZone, uuid } from '#validators/calendar/rules'

const link = () => vine.string().trim().minLength(8).maxLength(2000)

export const createCalendarValidator = vine.create({
  id: uuid().optional(),
  /** Subscribe to someone else's calendar by its .ics or webcal:// link. */
  sourceUrl: link().optional(),
  name: vine.string().trim().minLength(1).maxLength(80),
  color: color(),
  isVisible: vine.boolean().optional(),
  isDefault: vine.boolean().optional(),
  position: vine.number().withoutDecimals().min(0).max(10000).optional(),
})

export const updateCalendarValidator = vine.create({
  sourceUrl: link().optional(),
  name: vine.string().trim().minLength(1).maxLength(80).optional(),
  color: color().optional(),
  isVisible: vine.boolean().optional(),
  isDefault: vine.boolean().optional(),
  position: vine.number().withoutDecimals().min(0).max(10000).optional(),
})

/** How the calendar works for one person, on every device. */
export const updateSettingsValidator = vine.create({
  timeZone: timeZone().optional(),
  weekStart: vine.number().in([0, 1, 6]).optional(),
  defaultReminder: vine.number().withoutDecimals().min(0).max(40320).nullable().optional(),
  defaultDuration: vine.number().withoutDecimals().min(5).max(1440).optional(),
})

export const shareValidator = vine.create({
  email: vine.string().trim().email().maxLength(254),
  role: vine.enum(['view', 'edit']),
})

export const updateShareValidator = vine.create({
  role: vine.enum(['view', 'edit']),
})

export const alarmSettingValidator = vine.create({
  calendarId: uuid(),
  eventId: uuid().nullable().optional(),
  occurrenceStart: vine.string().maxLength(40).nullable().optional(),
  settings: alarmSettings(),
})
