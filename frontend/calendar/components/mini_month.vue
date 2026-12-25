<script setup lang="ts">
/**
 * The small month in the sidebar: pick a day to show it. Days with events
 * get a dot; arrows page through months without moving the calendar.
 */
import { computed, ref, watch } from 'vue'
import type { DateTime } from 'luxon'
import { ChevronLeft, ChevronRight } from '@lucide/vue'
import { dayKey, startOfWeek, today, weekdayNames } from '~/calendar/lib/time'
import { occurrencesIn } from '~/calendar/lib/occurrences'

const props = defineProps<{
  selected: DateTime
  rangeStart?: DateTime
  rangeEnd?: DateTime
  /** In the year view: always this month, without arrows. */
  month?: DateTime
}>()
const emit = defineEmits<{ pick: [day: DateTime]; pickMonth: [month: DateTime] }>()

const shown = ref((props.month ?? props.selected).startOf('month'))
watch(
  () => [props.selected, props.month] as const,
  ([day, month]) => {
    if (month) shown.value = month.startOf('month')
    else if (!day.hasSame(shown.value, 'month')) shown.value = day.startOf('month')
  }
)

const days = computed(() => {
  const first = startOfWeek(shown.value)
  return Array.from({ length: 42 }, (_, i) => first.plus({ days: i }))
})

const busy = computed(() => {
  const set = new Set<string>()
  const from = days.value[0]
  const to = days.value[41].plus({ days: 1 })
  for (const o of occurrencesIn(from, to)) {
    for (let d = o.start.startOf('day'); d < o.end && d < to; d = d.plus({ days: 1 }))
      set.add(dayKey(d))
    if (+o.end === +o.start) set.add(dayKey(o.start))
  }
  return set
})

const todayKey = computed(() => dayKey(today()))
const inRange = (day: DateTime) =>
  props.rangeStart && props.rangeEnd ? day >= props.rangeStart && day < props.rangeEnd : false
</script>

<template>
  <div class="select-none" data-testid="mini-month">
    <div class="mb-1 flex items-center justify-between pl-1.5">
      <button
        v-if="month"
        type="button"
        class="cursor-pointer text-px-14 font-semibold hover:text-brand"
        :aria-label="`Open ${shown.toFormat('MMMM yyyy')}`"
        @click="emit('pickMonth', shown)"
      >
        {{ shown.toFormat('MMMM') }}
      </button>
      <span v-else class="text-px-13.5 font-semibold">{{ shown.toFormat('MMMM yyyy') }}</span>
      <div v-if="!month" class="flex">
        <button
          type="button"
          class="inline-grid size-7 cursor-pointer place-items-center rounded-ui text-muted hover:bg-paper hover:text-ink"
          aria-label="Previous month"
          @click="shown = shown.minus({ months: 1 })"
        >
          <ChevronLeft :size="15" />
        </button>
        <button
          type="button"
          class="inline-grid size-7 cursor-pointer place-items-center rounded-ui text-muted hover:bg-paper hover:text-ink"
          aria-label="Next month"
          @click="shown = shown.plus({ months: 1 })"
        >
          <ChevronRight :size="15" />
        </button>
      </div>
    </div>
    <div class="grid grid-cols-7 text-center">
      <span
        v-for="(name, i) in weekdayNames('ccccc')"
        :key="i"
        class="py-1 text-px-11 font-medium text-subtle"
        >{{ name }}</span
      >
      <button
        v-for="day in days"
        :key="dayKey(day)"
        type="button"
        :class="[
          'relative mx-auto my-px inline-grid size-8 cursor-pointer place-items-center rounded-full text-px-12.5 transition-colors duration-100',
          !day.hasSame(shown, 'month') && (month ? 'invisible' : 'text-subtle'),
          dayKey(day) === dayKey(selected)
            ? 'bg-btn font-semibold text-btn-fg'
            : dayKey(day) === todayKey
              ? 'font-semibold text-brand hover:bg-paper'
              : inRange(day)
                ? 'bg-[color-mix(in_oklab,var(--brand)_12%,var(--card))] hover:bg-paper'
                : 'hover:bg-paper',
        ]"
        :aria-label="day.toFormat('cccc, MMMM d')"
        :aria-current="dayKey(day) === todayKey ? 'date' : undefined"
        @click="emit('pick', day)"
      >
        {{ day.day }}
        <span
          v-if="busy.has(dayKey(day)) && dayKey(day) !== dayKey(selected)"
          class="absolute bottom-[3px] size-[3px] rounded-full bg-current opacity-60"
          aria-hidden="true"
        />
      </button>
    </div>
  </div>
</template>
