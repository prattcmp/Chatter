<script setup lang="ts">
/** One occurrence, read-only, with Edit, Duplicate and Delete. */
import { computed, ref } from 'vue'
import { DateTime } from 'luxon'
import {
  Bell,
  BellOff,
  CalendarDays,
  CircleSlash,
  Copy,
  Globe,
  Lock,
  MapPin,
  Pencil,
  Repeat,
  Text,
  Trash2,
  Video,
  Link2,
} from '@lucide/vue'
import Modal from '~/calendar/components/modal.vue'
import AlarmDialog from '~/calendar/components/alarm_dialog.vue'
import { alarmFor } from '~/calendar/lib/alarms'
import { SOUND_NAMES, leadTimesSummary } from '@shared/calendar/alarms'
import { describeRrule, ruleZone } from '@shared/calendar/recurrence'
import { duplicate, openEditor, ui, ALL_DAY_REMINDERS } from '~/calendar/lib/editor'
import { removeOccurrence } from '~/calendar/lib/actions'
import { canEdit, store } from '~/calendar/lib/store'
import {
  floatingToZone,
  formatTime,
  formatTimeRange,
  minutesToText,
  zone,
} from '~/calendar/lib/time'
import { button, iconButton } from '~/styles'

const event = computed(() => (ui.details ? store.events[ui.details.eventId] : undefined))
const calendar = computed(() => (event.value ? store.calendars[event.value.calendarId] : undefined))

const shown = computed(() => {
  const e = event.value
  if (!e || !ui.details) return null
  const startMs = Date.parse(ui.details.occurrenceStart)
  const endMs = startMs + (Date.parse(e.endsAt) - Date.parse(e.startsAt))
  const start = e.allDay
    ? floatingToZone(startMs)
    : DateTime.fromMillis(startMs, { zone: zone.value })
  const end = e.allDay ? floatingToZone(endMs) : DateTime.fromMillis(endMs, { zone: zone.value })
  return {
    event: e,
    start,
    end,
    occurrenceStart: ui.details.occurrenceStart,
    key: ui.details.key,
    allDay: e.allDay,
    recurring: !!e.rrule || !!e.recurringEventId,
  }
})

/** The alarm this occurrence rings with (its own, its series', or its calendar's settings). */
const alarm = computed(() => {
  void store.alarmSettings
  return shown.value ? alarmFor(shown.value) : null
})
const alarmText = computed(() => {
  const a = alarm.value
  if (!a) return ''
  if (!a.enabled || !a.leadTimes.length) return 'No alarm'
  if (shown.value?.allDay) return reminders.value.join(', ') || leadTimesSummary(a.leadTimes)
  const times = leadTimesSummary(a.leadTimes)
  return `${times.charAt(0).toUpperCase()}${times.slice(1)} · ${SOUND_NAMES[a.sound]}`
})
const editingAlarm = ref(false)

const when = computed(() => {
  const s = shown.value
  if (!s) return ''
  if (s.event.allDay) {
    const last = s.end.minus({ days: 1 })
    return last.hasSame(s.start, 'day')
      ? s.start.toFormat('cccc, MMMM d, yyyy')
      : `${s.start.toFormat('ccc, MMM d')} – ${last.toFormat('ccc, MMM d, yyyy')}`
  }
  if (s.end.minus({ milliseconds: 1 }).hasSame(s.start, 'day')) {
    return `${s.start.toFormat('cccc, MMMM d')} · ${formatTimeRange(s.start, s.end)}`
  }
  return `${s.start.toFormat('ccc, MMM d')}, ${formatTime(s.start)} – ${s.end.toFormat('ccc, MMM d')}, ${formatTime(s.end)}`
})

/** The time on the event's own clock, when that's a different zone. */
const ownZone = computed(() => {
  const s = shown.value
  if (!s || s.event.allDay || s.event.timeZone === zone.value) return ''
  const local = s.start.setZone(s.event.timeZone)
  return `${formatTime(local)} in ${s.event.timeZone.replaceAll('_', ' ')}`
})

const repeat = computed(() => {
  const e = event.value
  if (!e?.rrule) return e?.recurringEventId ? 'Changed from a repeating event' : ''
  return describeRrule(e.rrule, DateTime.fromISO(e.startsAt, { zone: ruleZone(e) }))
})

const reminders = computed(() =>
  (event.value?.reminders ?? []).map((m) => {
    if (event.value?.allDay)
      return (
        ALL_DAY_REMINDERS.find((r) => r.value === m)?.label ??
        `${minutesToText(Math.abs(m))} ${m < 0 ? 'after' : 'before'} midnight`
      )
    return m === 0 ? 'At the start' : `${minutesToText(m)} before`
  })
)

const mapsUrl = computed(() => {
  const place = event.value?.location
  if (!place) return ''
  const q = encodeURIComponent(place)
  return /iPhone|iPad|Macintosh/.test(navigator.userAgent)
    ? `https://maps.apple.com/?q=${q}`
    : `https://www.google.com/maps/search/?api=1&query=${q}`
})

const editable = computed(() => (event.value ? canEdit(event.value.calendarId) : false))

/** "Join with Zoom" for known video services, else the site's name. */
const link = computed(() => {
  const url = event.value?.url
  if (!url) return null
  try {
    const host = new URL(url).hostname.replace(/^www\./, '')
    const video = [
      ['zoom.us', 'Zoom'],
      ['meet.google.com', 'Google Meet'],
      ['teams.microsoft.com', 'Microsoft Teams'],
      ['teams.live.com', 'Microsoft Teams'],
      ['webex.com', 'Webex'],
      ['whereby.com', 'Whereby'],
      ['meet.jit.si', 'Jitsi Meet'],
    ].find(([domain]) => host === domain || host.endsWith(`.${domain}`))
    return { url, video: !!video, label: video ? `Join with ${video[1]}` : host }
  } catch {
    return null
  }
})

function close() {
  ui.details = null
}

async function remove() {
  if (shown.value && (await removeOccurrence(shown.value))) close()
}
</script>

<template>
  <Modal v-if="shown && event" :title="event.title" width="460px" hide-title @close="close">
    <div class="flex items-start justify-between gap-3 px-5 pt-4">
      <div class="flex min-w-0 items-start gap-3">
        <span
          class="mt-[7px] size-3.5 shrink-0 rounded-[4px]"
          :style="{ backgroundColor: event.color ?? calendar?.color }"
          aria-hidden="true"
        />
        <div class="min-w-0">
          <h2
            class="text-px-19 leading-snug font-semibold tracking-[-0.01em] text-balance break-words"
          >
            {{ event.title }}
          </h2>
          <p class="mt-0.5 text-px-13.5 text-ink-2">{{ when }}</p>
          <p v-if="ownZone" class="text-px-12.5 text-muted">{{ ownZone }}</p>
        </div>
      </div>
      <div class="flex shrink-0 gap-1.5">
        <button
          type="button"
          :class="iconButton"
          aria-label="Duplicate"
          title="Duplicate"
          @click="duplicate(shown)"
        >
          <Copy :size="15" />
        </button>
        <button
          v-if="editable"
          type="button"
          :class="iconButton"
          aria-label="Delete"
          title="Delete"
          data-testid="details-delete"
          @click="remove"
        >
          <Trash2 :size="15" />
        </button>
        <button type="button" :class="iconButton" aria-label="Close" @click="close">
          <svg
            viewBox="0 0 24 24"
            class="size-4"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
          >
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>

    <div v-if="link" class="px-5 pt-4">
      <a
        :href="link.url"
        target="_blank"
        rel="noopener noreferrer"
        :class="[link.video ? button() : button({ variant: 'secondary' }), 'max-w-full']"
        data-testid="details-link"
      >
        <Video v-if="link.video" :size="15" /><Link2 v-else :size="15" />
        <span class="truncate">{{ link.label }}</span>
      </a>
    </div>

    <dl class="flex flex-col gap-3 px-5 pt-4 pb-5 text-px-13.5">
      <div v-if="repeat" class="flex items-start gap-3">
        <dt class="sr-only">Repeats</dt>
        <Repeat :size="16" class="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
        <dd class="text-ink-2">{{ repeat }}</dd>
      </div>
      <div v-if="event.location" class="flex items-start gap-3">
        <dt class="sr-only">Where</dt>
        <MapPin :size="16" class="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
        <dd class="min-w-0 break-words">
          <a
            :href="mapsUrl"
            target="_blank"
            rel="noopener"
            class="text-ink underline decoration-line-2 underline-offset-3 hover:decoration-brand"
            >{{ event.location }}</a
          >
        </dd>
      </div>
      <div v-if="calendar" class="flex items-start gap-3">
        <dt class="sr-only">Calendar</dt>
        <CalendarDays :size="16" class="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
        <dd class="text-ink-2">
          {{ calendar.name }}
          <span v-if="calendar.owner" class="text-muted">
            · shared by {{ calendar.owner.name || calendar.owner.email || 'someone' }}</span
          >
        </dd>
      </div>
      <div v-if="!event.busy" class="flex items-start gap-3">
        <dt class="sr-only">Availability</dt>
        <CircleSlash :size="16" class="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
        <dd class="text-ink-2">Shows you as free</dd>
      </div>
      <div v-if="!editable" class="flex items-start gap-3">
        <dt class="sr-only">Access</dt>
        <Lock :size="16" class="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
        <dd class="text-ink-2">
          {{
            calendar?.subscribed
              ? 'From a subscribed calendar, so it can’t be changed here'
              : 'You can view this calendar but not change it'
          }}
        </dd>
      </div>
      <div v-if="alarm" class="flex items-center gap-3" data-testid="details-alarm">
        <dt class="sr-only">Alarm</dt>
        <component
          :is="alarm.enabled && alarm.leadTimes.length ? Bell : BellOff"
          :size="16"
          class="shrink-0 text-muted"
          aria-hidden="true"
        />
        <dd class="flex min-w-0 flex-1 items-center justify-between gap-2">
          <span class="text-ink-2">
            {{ alarmText }}
            <span v-if="alarm.customized" class="text-muted">· your own setting</span>
          </span>
          <button
            type="button"
            :class="button({ variant: 'ghost', size: 'sm' })"
            data-testid="details-alarm-change"
            @click="editingAlarm = true"
          >
            Change
          </button>
        </dd>
      </div>
      <div
        v-if="!event.allDay && event.timeZone !== zone && !ownZone"
        class="flex items-start gap-3"
      >
        <Globe :size="16" class="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
        <dd class="text-ink-2">{{ event.timeZone }}</dd>
      </div>
      <div v-if="event.description" class="flex items-start gap-3">
        <dt class="sr-only">Notes</dt>
        <Text :size="16" class="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
        <dd class="min-w-0 leading-[1.6] break-words whitespace-pre-wrap text-ink-2">
          {{ event.description }}
        </dd>
      </div>
    </dl>

    <AlarmDialog
      v-if="editingAlarm && shown"
      :calendar-id="event.calendarId"
      :occurrence="shown"
      @close="editingAlarm = false"
    />

    <template v-if="editable" #footer>
      <button
        type="button"
        :class="button()"
        data-autofocus
        data-testid="details-edit"
        @click="openEditor(shown)"
      >
        <Pencil :size="15" /> Edit
      </button>
    </template>
  </Modal>
</template>
