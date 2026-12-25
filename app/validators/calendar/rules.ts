import vine from '@vinejs/vine'
import { DateTime, IANAZone } from 'luxon'
import { validateRrule } from '#shared/calendar/recurrence'
import { SNOOZE_CHOICES, SOUNDS, VOLUMES } from '#shared/calendar/alarms'

/** An ISO 8601 date-time with an offset or Z; becomes a UTC DateTime. */
const isoInstantRule = vine.createRule((value, _, field) => {
  if (typeof value !== 'string') return
  const parsed = DateTime.fromISO(value, { setZone: true })
  if (!parsed.isValid || !/(Z|[+-]\d\d:?\d\d)$/.test(value)) {
    field.report('The {{ field }} field must be an ISO date-time with a time zone', 'iso', field)
  }
})

export const isoInstant = () =>
  vine
    .string()
    .use(isoInstantRule())
    .transform((value) => DateTime.fromISO(value, { zone: 'utc' }))

const timeZoneRule = vine.createRule((value, _, field) => {
  if (typeof value !== 'string' || !IANAZone.isValidZone(value)) {
    field.report('The {{ field }} field must be an IANA time zone', 'timeZone', field)
  }
})

export const timeZone = () => vine.string().maxLength(64).use(timeZoneRule())

const rruleRule = vine.createRule((value, _, field) => {
  if (typeof value !== 'string') return
  const problem = validateRrule(value)
  if (problem) field.report(problem, 'rrule', field)
})

export const rrule = () => vine.string().maxLength(500).use(rruleRule())

export const color = () => vine.string().regex(/^#[0-9a-fA-F]{6}$/)

export const uuid = () => vine.string().uuid()

/**
 * Up to 5 reminders, in minutes before the start (up to 4 weeks). All-day
 * events count from midnight, so -540 is 9 AM on the day.
 */
export const reminders = () =>
  vine.array(vine.number().withoutDecimals().min(-1440).max(40320)).maxLength(5).distinct()

/** Alarm settings (shared/alarms.ts); every field is optional. */
export const alarmSettings = () =>
  vine.object({
    enabled: vine.boolean().optional(),
    leadTimes: vine
      .array(vine.number().withoutDecimals().min(-1440).max(40320))
      .maxLength(5)
      .distinct()
      .optional(),
    sound: vine.enum(SOUNDS).optional(),
    volume: vine.enum(VOLUMES).optional(),
    escalates: vine.boolean().optional(),
    snooze: vine
      .number()
      .in([...SNOOZE_CHOICES])
      .optional(),
    label: vine.string().trim().maxLength(100).nullable().optional(),
  })
