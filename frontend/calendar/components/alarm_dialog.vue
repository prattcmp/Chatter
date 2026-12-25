<script setup lang="ts">
/**
 * Alarm settings for a calendar (its defaults), or for one event: just this
 * occurrence, or every event in its series.
 */
import { computed, ref, watch } from 'vue'
import { toast } from 'vue-sonner'
import Modal from '~/calendar/components/modal.vue'
import AlarmFields from '~/calendar/components/alarm_fields.vue'
import {
  alarmSettingFor,
  calendarById,
  clearAlarmSettings,
  saveAlarmSettings,
  type AlarmTarget,
} from '~/calendar/lib/store'
import { occurrenceKeyOf, seriesIdOf } from '~/calendar/lib/alarms'
import { calendarDefaults, resolveAlarm, type AlarmSettings } from '@shared/calendar/alarms'
import type { Shown } from '~/calendar/lib/occurrences'
import { formatTime } from '~/calendar/lib/time'
import { button, menu } from '~/styles'

const props = defineProps<{
  calendarId: string
  /** An event's occurrence; none for the calendar's defaults. */
  occurrence?: Pick<Shown, 'event' | 'occurrenceStart' | 'allDay' | 'recurring' | 'start'>
}>()
const emit = defineEmits<{ close: [] }>()

const calendar = computed(() => calendarById(props.calendarId))
const subscribed = computed(() => !!calendar.value?.subscribed)
type Scope = 'event' | 'series'
const scope = ref<Scope>('event')

const calendarTarget = computed<AlarmTarget>(() => ({ calendarId: props.calendarId }))
const seriesTarget = computed<AlarmTarget | null>(() =>
  props.occurrence ? { calendarId: props.calendarId, eventId: seriesIdOf(props.occurrence) } : null
)
const occurrenceTarget = computed<AlarmTarget | null>(() =>
  props.occurrence?.recurring
    ? {
        calendarId: props.calendarId,
        eventId: seriesIdOf(props.occurrence),
        occurrenceStart: occurrenceKeyOf(props.occurrence),
      }
    : null
)

/** One-off events have one level: the event (stored like a series). */
const target = computed(() => {
  if (!props.occurrence) return calendarTarget.value
  return scope.value === 'event' && occurrenceTarget.value
    ? occurrenceTarget.value
    : seriesTarget.value!
})

// Open on the series when that's where this event's settings come from.
if (
  props.occurrence?.recurring &&
  !alarmSettingFor(occurrenceTarget.value!) &&
  alarmSettingFor(seriesTarget.value!)
) {
  scope.value = 'series'
}

/** What an unset field follows here: the calendar, or for one occurrence its series. */
const fallback = computed(() => {
  const base = {
    calendar: alarmSettingFor(calendarTarget.value)?.settings,
    reminders: props.occurrence?.event.reminders ?? [],
    allDay: props.occurrence?.allDay ?? false,
    subscribed: subscribed.value,
  }
  if (props.occurrence && scope.value === 'event' && props.occurrence.recurring) {
    return resolveAlarm({ ...base, series: alarmSettingFor(seriesTarget.value!)?.settings })
  }
  return resolveAlarm(base)
})
const fallbackName = computed(() =>
  props.occurrence &&
  scope.value === 'event' &&
  props.occurrence.recurring &&
  alarmSettingFor(seriesTarget.value!)
    ? 'Series setting'
    : 'Calendar default'
)

function load(): AlarmSettings {
  const saved = alarmSettingFor(target.value)?.settings
  if (props.occurrence) return { ...saved }
  return { ...calendarDefaults(subscribed.value), ...saved }
}
const draft = ref<AlarmSettings>(load())
watch(scope, () => (draft.value = load()))

const hasSaved = computed(() => !!alarmSettingFor(target.value))

function save() {
  const settings = { ...draft.value }
  if (props.occurrence && settings.enabled === true && fallback.value.enabled)
    delete settings.enabled
  if (settings.label !== undefined && !settings.label?.trim()) delete settings.label
  if (props.occurrence && !Object.keys(settings).length) {
    clearAlarmSettings(target.value)
  } else {
    if (settings.leadTimes) settings.leadTimes = [...new Set(settings.leadTimes)]
    saveAlarmSettings(target.value, settings)
  }
  // Changing the whole series: this event follows the series from now on.
  if (scope.value === 'series' && occurrenceTarget.value) clearAlarmSettings(occurrenceTarget.value)
  toast.success('Alarm saved')
  emit('close')
}

const resetLabel = computed(() => {
  if (!props.occurrence) return 'Reset'
  return fallbackName.value === 'Series setting'
    ? 'Follow the series'
    : 'Use the calendar’s settings'
})

function reset() {
  clearAlarmSettings(target.value)
  toast.success(
    props.occurrence ? 'Back to the calendar’s alarm settings' : 'Back to the usual alarm settings'
  )
  emit('close')
}

const title = computed(() =>
  props.occurrence
    ? `Alarm for ${props.occurrence.event.title}`
    : `Alarms for ${calendar.value?.name ?? 'calendar'}`
)
const description = computed(() => {
  if (!props.occurrence) {
    return subscribed.value
      ? 'Every event in this calendar rings with these settings, unless you change an event’s own.'
      : 'Events in this calendar ring at their own reminders, or at the times below if they have none, with this tone.'
  }
  const when = props.occurrence.allDay
    ? props.occurrence.start.toFormat('cccc, LLL d')
    : `${props.occurrence.start.toFormat('cccc, LLL d')} at ${formatTime(props.occurrence.start)}`
  return `${when}. These settings are yours; others who see this calendar keep their own.`
})
</script>

<template>
  <Modal :title="title" width="520px" @close="emit('close')">
    <div class="flex flex-col gap-5 px-5 py-5" data-testid="alarm-dialog">
      <p class="text-px-13.5 text-pretty text-muted">{{ description }}</p>

      <div v-if="occurrence?.recurring" class="flex flex-col gap-1.5">
        <div :class="[menu.segmented, 'self-start']" role="group" aria-label="Apply to">
          <button
            type="button"
            :class="menu.segment"
            :aria-pressed="scope === 'event'"
            data-testid="alarm-scope-event"
            @click="scope = 'event'"
          >
            This event
          </button>
          <button
            type="button"
            :class="menu.segment"
            :aria-pressed="scope === 'series'"
            data-testid="alarm-scope-series"
            @click="scope = 'series'"
          >
            All events in the series
          </button>
        </div>
        <span class="text-px-12.5 text-muted">
          {{
            scope === 'event'
              ? 'Changes apply only to this event.'
              : 'Changes apply to every event in the series, except ones you changed on their own.'
          }}
        </span>
      </div>

      <AlarmFields
        :key="scope"
        v-model="draft"
        :fallback="occurrence ? fallback : undefined"
        :fallback-name="fallbackName"
        :event-title="occurrence ? occurrence.event.title : undefined"
        :allow-no-times="!occurrence && !subscribed"
      />
    </div>
    <template #footer>
      <button
        v-if="hasSaved"
        type="button"
        :class="[button({ variant: 'quietDanger' }), 'mr-auto']"
        data-testid="alarm-reset"
        @click="reset"
      >
        {{ resetLabel }}
      </button>
      <button type="button" :class="button({ variant: 'secondary' })" @click="emit('close')">
        Cancel
      </button>
      <button type="button" :class="button()" data-testid="alarm-save" @click="save">Save</button>
    </template>
  </Modal>
</template>
