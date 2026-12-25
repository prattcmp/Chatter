/**
 * The changes people make from the calendar, with the questions they need
 * (which occurrences, are you sure) and a toast that can undo simple ones.
 */
import { toast } from 'vue-sonner'
import type { DateTime } from 'luxon'
import { askScope, confirm } from '~/calendar/lib/dialogs'
import { closeEditor, toFields, ui, type Draft } from '~/calendar/lib/editor'
import { createEvent, deleteEvent, store, updateEvent } from '~/calendar/lib/store'
import { zoneToFloating } from '~/calendar/lib/time'
import type { Shown } from '~/calendar/lib/occurrences'
import type { CalEvent, EventFields } from '~/calendar/lib/types'

export function fieldsOf(event: CalEvent): EventFields {
  return {
    calendarId: event.calendarId,
    title: event.title,
    description: event.description,
    location: event.location,
    color: event.color,
    url: event.url,
    busy: event.busy,
    allDay: event.allDay,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    timeZone: event.timeZone,
    rrule: event.rrule,
    reminders: event.reminders,
  }
}

/** Saves the open editor. Returns false if it stays open (a question was cancelled). */
export async function saveEditor(): Promise<boolean> {
  const editor = ui.editor
  if (!editor) return false
  const fields = toFields(editor.draft)
  if (!editor.eventId) {
    createEvent(fields)
    closeEditor()
    toast.success('Event added', { description: fields.title })
    return true
  }
  const event = store.events[editor.eventId]
  if (!event) {
    closeEditor()
    return true
  }
  if (JSON.stringify(editor.draft) === editor.original) {
    closeEditor()
    return true
  }
  if (event.rrule) {
    const original = JSON.parse(editor.original) as Draft
    const ruleChanged = JSON.stringify(original.repeat) !== JSON.stringify(editor.draft.repeat)
    const scope = await askScope('save', !ruleChanged)
    if (!scope) return false
    updateEvent(
      event.id,
      scope === 'this' ? { ...fields, rrule: null } : fields,
      scope,
      editor.occurrenceStart ?? undefined
    )
  } else {
    const before = fieldsOf(event)
    updateEvent(event.id, fields)
    toast.success('Event saved', {
      description: fields.title,
      action: { label: 'Undo', onClick: () => updateEvent(event.id, before) },
    })
  }
  closeEditor()
  return true
}

/** Deletes an occurrence (asking which ones, for a series). */
export async function removeOccurrence(shown: Pick<Shown, 'event' | 'occurrenceStart'>) {
  const event = shown.event
  if (event.rrule) {
    const scope = await askScope('delete')
    if (!scope) return false
    deleteEvent(event.id, scope, shown.occurrenceStart)
    toast.success(scope === 'this' ? 'Event deleted' : 'Events deleted')
    return true
  }
  const ok = await confirm({
    title: 'Delete event?',
    message: `“${event.title}” will be removed from every device.`,
    confirmLabel: 'Delete',
    danger: true,
  })
  if (!ok) return false
  const before = fieldsOf(event)
  deleteEvent(event.id)
  toast.success('Event deleted', {
    description: event.title,
    action: { label: 'Undo', onClick: () => createEvent(before) },
  })
  return true
}

/**
 * Moves (or resizes) an occurrence to new times, from dragging it on the
 * grid. Times are on the screen's clock; all-day stays all-day.
 */
export async function moveOccurrence(shown: Shown, start: DateTime, end: DateTime) {
  const event = shown.event
  const fields: EventFields = event.allDay
    ? {
        ...fieldsOf(event),
        startsAt: zoneToFloating(start).toUTC().toISO()!,
        endsAt: zoneToFloating(end).toUTC().toISO()!,
      }
    : { ...fieldsOf(event), startsAt: start.toUTC().toISO()!, endsAt: end.toUTC().toISO()! }
  if (+start === +shown.start && +end === +shown.end) return
  if (event.rrule) {
    const scope = await askScope('save')
    if (!scope) return
    updateEvent(
      event.id,
      scope === 'this' ? { ...fields, rrule: null } : fields,
      scope,
      shown.occurrenceStart
    )
    return
  }
  const before = fieldsOf(event)
  updateEvent(event.id, fields)
  toast.success('Event moved', {
    description: event.title,
    action: { label: 'Undo', onClick: () => updateEvent(event.id, before) },
  })
}
