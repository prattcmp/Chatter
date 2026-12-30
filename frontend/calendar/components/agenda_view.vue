<script setup lang="ts">
/** A list of the coming days that have events, from the chosen day. */
import { computed, ref, watch } from 'vue'
import type { DateTime } from 'luxon'
import { CalendarPlus, MapPin, Repeat } from '@lucide/vue'
import { dayKey, formatTimeRange, formatTime, today } from '~/calendar/lib/time'
import { occurrencesIn, type Shown } from '~/calendar/lib/occurrences'
import { openDetails, openNewEvent } from '~/calendar/lib/editor'
import { button } from '~/styles'

const props = defineProps<{ date: DateTime }>()
const emit = defineEmits<{ openDay: [day: DateTime] }>()

const STEP_DAYS = 30
const length = ref(STEP_DAYS)
watch(
  () => dayKey(props.date),
  () => (length.value = STEP_DAYS)
)

const end = computed(() => props.date.plus({ days: length.value }))

const groups = computed(() => {
  const byDay = new Map<string, { day: DateTime; items: { shown: Shown; note: string }[] }>()
  for (const o of occurrencesIn(props.date, end.value)) {
    // A multi-day event shows on each of its days.
    const lastDay = (+o.end > +o.start ? o.end.minus({ milliseconds: 1 }) : o.start).startOf('day')
    const firstDay = o.start.startOf('day')
    const total = Math.round(lastDay.diff(firstDay, 'days').days) + 1
    for (let d = firstDay, i = 1; d <= lastDay; d = d.plus({ days: 1 }), i++) {
      if (d < props.date || d >= end.value) continue
      const key = dayKey(d)
      if (!byDay.has(key)) byDay.set(key, { day: d, items: [] })
      let note: string
      if (o.allDay) note = total > 1 ? `Day ${i} of ${total}` : 'All day'
      else if (total === 1) note = formatTimeRange(o.start, o.end)
      else if (i === 1) note = `From ${formatTime(o.start)}`
      else if (i === total) note = `Until ${formatTime(o.end)}`
      else note = 'All day'
      byDay.get(key)!.items.push({ shown: o, note })
    }
  }
  return [...byDay.values()].sort((a, b) => +a.day - +b.day)
})

const todayKey = computed(() => dayKey(today()))
</script>

<template>
  <div class="scroll-quiet min-h-0 flex-1 overflow-y-auto" data-testid="agenda-view">
    <div class="mx-auto w-full max-w-[760px] px-5 py-5 max-[640px]:px-3 max-[640px]:pb-24">
      <div v-if="!groups.length" class="mt-10 flex flex-col items-center gap-3 text-center">
        <p class="text-px-15 text-ink-2">Nothing planned for the next {{ length }} days.</p>
        <button
          type="button"
          :class="button({ variant: 'secondary' })"
          @click="openNewEvent({ start: date.set({ hour: 9 }) })"
        >
          <CalendarPlus :size="16" /> Add an event
        </button>
      </div>

      <section
        v-for="group in groups"
        :key="dayKey(group.day)"
        class="mb-6 flex gap-4 max-[640px]:gap-3 compact:mb-4"
      >
        <button
          type="button"
          class="flex w-14 shrink-0 cursor-pointer flex-col items-center rounded-ui pt-1 hover:bg-card"
          :aria-label="`Open ${group.day.toFormat('cccc, MMMM d')}`"
          @click="emit('openDay', group.day)"
        >
          <span
            :class="[
              'text-px-11.5 font-medium uppercase',
              dayKey(group.day) === todayKey ? 'text-brand' : 'text-muted',
            ]"
          >
            {{ group.day.toFormat('ccc') }}
          </span>
          <span
            :class="[
              'inline-grid size-9 place-items-center rounded-full text-px-19',
              dayKey(group.day) === todayKey ? 'bg-btn font-semibold text-btn-fg' : 'text-ink',
            ]"
          >
            {{ group.day.day }}
          </span>
          <span class="text-px-11 text-subtle">{{ group.day.toFormat('MMM') }}</span>
        </button>
        <ul class="flex min-w-0 flex-1 flex-col gap-2.5 border-t border-line pt-2 compact:gap-1.5">
          <li v-for="entry in group.items" :key="entry.shown.key">
            <button
              type="button"
              class="event-chip flex w-full cursor-pointer items-start gap-3 rounded-ui px-3.5 py-3 text-left transition-[filter] hover:brightness-[0.98] compact:py-2.5 dark:hover:brightness-110"
              :style="{ '--event': entry.shown.color }"
              :data-testid="`event-${entry.shown.event.title}`"
              @click="openDetails(entry.shown)"
            >
              <span class="w-[118px] shrink-0 pt-px text-px-12.5 text-muted max-[640px]:w-[88px]">{{
                entry.note
              }}</span>
              <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                <span class="flex items-center gap-1.5 text-px-14 font-semibold">
                  <span class="truncate">{{ entry.shown.event.title }}</span>
                  <Repeat
                    v-if="entry.shown.recurring"
                    :size="12"
                    class="shrink-0 text-muted"
                    aria-label="Repeats"
                  />
                </span>
                <span
                  v-if="entry.shown.event.location"
                  class="flex items-center gap-1 truncate text-px-12.5 text-muted"
                >
                  <MapPin :size="12" class="shrink-0" /> {{ entry.shown.event.location }}
                </span>
              </span>
              <span class="hidden shrink-0 pt-px text-px-12 text-subtle min-[641px]:inline">{{
                entry.shown.calendar.name
              }}</span>
            </button>
          </li>
        </ul>
      </section>

      <div class="mt-6 flex justify-center">
        <button
          type="button"
          :class="button({ variant: 'secondary', size: 'sm' })"
          @click="length += STEP_DAYS"
        >
          Show {{ STEP_DAYS }} more days
        </button>
      </div>
    </div>
  </div>
</template>
