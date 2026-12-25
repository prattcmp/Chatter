<script setup lang="ts">
/**
 * Quick add: type an event the way you'd say it ("Lunch with Sam tomorrow
 * at noon") and press Enter. The line under the box shows how it was read;
 * "More options" opens the full editor with it filled in.
 */
import { computed, ref } from 'vue'
import { toast } from 'vue-sonner'
import { Sparkles } from '@lucide/vue'
import { describeRrule, parseRrule } from '@shared/calendar/recurrence'
import { parseQuickAdd } from '@shared/calendar/quick_add'
import { createEvent, defaultCalendar, user } from '~/calendar/lib/store'
import { openNewEvent, ui } from '~/calendar/lib/editor'
import { formatTime, formatTimeRange, now, zone } from '~/calendar/lib/time'
import { field } from '~/styles'

const emit = defineEmits<{ done: [] }>()
const text = ref('')
const input = ref<HTMLInputElement | null>(null)
defineExpose({ focus: () => input.value?.focus() })

const parsed = computed(() =>
  text.value.trim() ? parseQuickAdd(text.value, now(), user.value?.defaultDuration ?? 60) : null
)

const summary = computed(() => {
  const p = parsed.value
  if (!p) return ''
  const when = p.allDay
    ? p.end.diff(p.start, 'days').days > 1
      ? `${p.start.toFormat('ccc, MMM d')} – ${p.end.minus({ days: 1 }).toFormat('ccc, MMM d')}`
      : `${p.start.toFormat('ccc, MMM d')}, all day`
    : p.start.hasSame(p.end.minus({ milliseconds: 1 }), 'day')
      ? `${p.start.toFormat('ccc, MMM d')}, ${formatTimeRange(p.start, p.end)}`
      : `${p.start.toFormat('ccc, MMM d')}, ${formatTime(p.start)}`
  const repeat = p.rrule
    ? ` · ${describeRrule(p.rrule, p.allDay ? p.start.setZone('utc', { keepLocalTime: true }) : p.start)}`
    : ''
  const place = p.location ? ` · ${p.location}` : ''
  return `${p.title} · ${when}${repeat}${place}`
})

function add() {
  const p = parsed.value
  const calendar = defaultCalendar.value
  if (!p || !calendar) return
  const reminder = user.value?.defaultReminder
  const event = createEvent({
    calendarId: calendar.id,
    title: p.title,
    description: null,
    location: p.location,
    color: null,
    url: null,
    busy: true,
    allDay: p.allDay,
    startsAt: (p.allDay ? p.start.setZone('utc', { keepLocalTime: true }) : p.start)
      .toUTC()
      .toISO()!,
    endsAt: (p.allDay ? p.end.setZone('utc', { keepLocalTime: true }) : p.end).toUTC().toISO()!,
    timeZone: zone.value,
    rrule: p.rrule,
    reminders: !p.allDay && reminder !== null && reminder !== undefined ? [reminder] : [],
  })
  toast.success('Event added', { description: summary.value })
  text.value = ''
  emit('done')
  return event
}

function clear() {
  text.value = ''
  input.value?.blur()
}

function moreOptions() {
  const p = parsed.value
  if (!p) return
  openNewEvent({ start: p.start, end: p.end, allDay: p.allDay })
  if (ui.editor) {
    ui.editor.draft.title = p.title
    ui.editor.draft.location = p.location ?? ''
    if (p.rrule) {
      const ruleStart = p.allDay ? p.start.setZone('utc', { keepLocalTime: true }) : p.start
      ui.editor.draft.repeat = parseRrule(p.rrule, ruleStart)
    }
  }
  text.value = ''
  emit('done')
}
</script>

<template>
  <form class="flex flex-col gap-1.5" @submit.prevent="add">
    <label class="relative">
      <span class="sr-only">Quick add an event</span>
      <Sparkles
        :size="15"
        class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-subtle"
      />
      <input
        ref="input"
        v-model="text"
        :class="[field.input, 'w-full pl-8']"
        placeholder="Quick add: Lunch tomorrow at noon"
        enterkeyhint="done"
        autocomplete="off"
        data-testid="quick-add"
        @keydown.escape="clear"
      />
    </label>
    <div
      v-if="parsed"
      class="flex flex-col gap-1 px-1 text-px-12 leading-snug text-muted"
      aria-live="polite"
    >
      <span data-testid="quick-add-preview">{{ summary }}</span>
      <span class="flex gap-3">
        <button type="submit" class="cursor-pointer font-medium text-brand hover:underline">
          Add
        </button>
        <button
          type="button"
          class="cursor-pointer font-medium hover:text-ink hover:underline"
          @click="moreOptions"
        >
          More options
        </button>
      </span>
    </div>
  </form>
</template>
