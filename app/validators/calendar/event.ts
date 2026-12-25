import vine from '@vinejs/vine'
import { color, isoInstant, reminders, rrule, timeZone, uuid } from '#validators/calendar/rules'

/** Every field of an event, as the app sends it when saving one. */
const fields = {
  calendarId: uuid(),
  title: vine.string().trim().minLength(1).maxLength(200),
  description: vine.string().maxLength(10000).nullable().optional(),
  location: vine.string().trim().maxLength(300).nullable().optional(),
  color: color().nullable().optional(),
  url: vine
    .string()
    .trim()
    .maxLength(2000)
    .url({ require_protocol: true, protocols: ['http', 'https'] })
    .nullable()
    .optional(),
  busy: vine.boolean().optional(),
  allDay: vine.boolean(),
  startsAt: isoInstant(),
  endsAt: isoInstant(),
  timeZone: timeZone(),
  rrule: rrule().nullable().optional(),
  exdates: vine.array(isoInstant()).maxLength(1000).optional(),
  reminders: reminders().optional(),
}

export const createEventValidator = vine.create({
  // Made by the app, so a create sent twice (offline retries) lands once.
  id: uuid().optional(),
  ...fields,
  recurringEventId: uuid().nullable().optional(),
  originalStartsAt: isoInstant().nullable().optional(),
})

export const updateEventValidator = vine.create({
  ...fields,
  // Which occurrences of a series the change is for, and which one was opened.
  scope: vine.enum(['all', 'this', 'following']).optional(),
  occurrence: isoInstant().optional(),
  // The id for the event split off ("this" or "following"), made by the app.
  newId: uuid().optional(),
})

export const deleteEventValidator = vine.create({
  scope: vine.enum(['all', 'this', 'following']).optional(),
  occurrence: isoInstant().optional(),
})

export const rangeValidator = vine.create({
  from: isoInstant(),
  to: isoInstant(),
  expand: vine.boolean().optional(),
})

export const searchValidator = vine.create({
  q: vine.string().trim().minLength(1).maxLength(100),
  limit: vine.number().withoutDecimals().min(1).max(200).optional(),
})

export const syncValidator = vine.create({
  since: isoInstant().optional(),
  /** The device's time zone, for an account's first visit. */
  timeZone: timeZone().optional(),
})

/** Up to 500 events from an .ics file, all into one calendar. */
export const importEventsValidator = vine.create({
  calendarId: uuid(),
  events: vine
    .array(
      vine.object({
        id: uuid(),
        ...fields,
        calendarId: uuid().optional(),
        recurringEventId: uuid().nullable().optional(),
        originalStartsAt: isoInstant().nullable().optional(),
      })
    )
    .minLength(1)
    .maxLength(500),
})
