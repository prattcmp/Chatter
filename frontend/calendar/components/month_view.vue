<script setup lang="ts">
/**
 * The month: one row per week. Events over several days (and all-day ones)
 * are bars across the days; others are a line with a dot and the time. When
 * a day runs out of room it shows "+N more", which opens that day. With a
 * mouse, drag an event to another day to move it.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import type { DateTime } from 'luxon'
import { dayKey, formatTime, startOfWeek, today } from '~/calendar/lib/time'
import { occurrencesIn, packBars, spansDays, type Shown } from '~/calendar/lib/occurrences'
import { openDetails, openNewEvent } from '~/calendar/lib/editor'
import { moveOccurrence } from '~/calendar/lib/actions'
import { canEdit } from '~/calendar/lib/store'
import { isWeekend, prefs } from '~/calendar/lib/prefs'

const props = defineProps<{ date: DateTime }>()
const emit = defineEmits<{ openDay: [day: DateTime] }>()

/** Height of one event line, and the room the day number takes at the top. */
const LINE = 22
const HEADER = 28

const weeks = computed(() => {
  const first = startOfWeek(props.date.startOf('month'))
  const last = startOfWeek(props.date.endOf('month'))
  const count = Math.round(last.diff(first, 'weeks').weeks) + 1
  return Array.from({ length: count }, (_, w) =>
    Array.from({ length: 7 }, (__, d) => first.plus({ days: w * 7 + d })).filter(
      (day) => !prefs.hideWeekends || !isWeekend(day.weekday)
    )
  )
})
const cols = computed(() => weeks.value[0].length)
const headers = computed(() => weeks.value[0].map((d) => d.toFormat('ccc')))

const occurrences = computed(() => {
  const days = weeks.value.flat()
  return occurrencesIn(days[0], days[days.length - 1].plus({ days: 1 }))
})

/** How many event lines fit in a day cell (measured). */
const grid = ref<HTMLElement | null>(null)
const lanesFit = ref(3)
let observer: ResizeObserver | undefined
onMounted(() => {
  observer = new ResizeObserver(() => {
    const row = grid.value?.querySelector<HTMLElement>('[data-week]')
    if (row) lanesFit.value = Math.max(1, Math.floor((row.clientHeight - HEADER - 4) / LINE))
  })
  if (grid.value) observer.observe(grid.value)
})
onBeforeUnmount(() => observer?.disconnect())

interface Item {
  shown: Shown
  startCol: number
  endCol: number
  lane: number
  bar: boolean
  continuesBefore: boolean
  continuesAfter: boolean
}

const rows = computed(() =>
  weeks.value.map((days) => {
    const rowStart = days[0]
    const rowEnd = days[days.length - 1].plus({ days: 1 })
    const inRow = occurrences.value.filter(
      (o) => o.start < rowEnd && (o.end > rowStart || (+o.end === +o.start && o.start >= rowStart))
    )
    const items: Item[] = packBars(inRow.filter(spansDays), days).map((b) => ({
      shown: b.item,
      startCol: b.startCol,
      endCol: b.endCol,
      lane: b.lane,
      bar: true,
      continuesBefore: b.continuesBefore,
      continuesAfter: b.continuesAfter,
    }))
    // Single-day events take the first free lane of their day.
    const taken = days.map(
      (_, col) =>
        new Set(items.filter((i) => i.startCol <= col && i.endCol >= col).map((i) => i.lane))
    )
    for (const o of inRow.filter((x) => !spansDays(x))) {
      const col = days.findIndex((d) => d.hasSame(o.start, 'day'))
      if (col < 0) continue
      let lane = 0
      while (taken[col].has(lane)) lane++
      taken[col].add(lane)
      items.push({
        shown: o,
        startCol: col,
        endCol: col,
        lane,
        bar: false,
        continuesBefore: false,
        continuesAfter: false,
      })
    }

    // Room per day: all lanes, or one fewer when "+N more" has to show.
    const fit = lanesFit.value
    const limit = days.map((_, col) => {
      const used = Math.max(0, ...[...taken[col]].map((l) => l + 1))
      return used > fit ? fit - 1 : fit
    })
    const visible = (i: Item) => {
      let min = Infinity
      for (let c = i.startCol; c <= i.endCol; c++) min = Math.min(min, limit[c])
      return i.lane < min
    }
    const more = days.map(
      (_, col) => items.filter((i) => i.startCol <= col && i.endCol >= col && !visible(i)).length
    )
    // The week number of the row's Thursday (ISO weeks), or its first day.
    const week = (days.find((d) => d.weekday === 4) ?? days[0]).weekNumber
    return { days, items: items.filter(visible), more, limit, week }
  })
)

const todayKey = computed(() => dayKey(today()))

function createOn(day: DateTime) {
  openNewEvent({ start: day.set({ hour: 9 }), end: day.set({ hour: 9 }).plus({ minutes: 60 }) })
}

/* ------------------------- Dragging to another day ------------------------ */

const drag = reactive({
  item: null as Shown | null,
  x: 0,
  y: 0,
  from: '',
  target: '',
  active: false,
})

function dayAt(event: PointerEvent) {
  const rect = grid.value!.getBoundingClientRect()
  const row = Math.floor(((event.clientY - rect.top) / rect.height) * rows.value.length)
  const col = Math.floor(((event.clientX - rect.left) / rect.width) * cols.value)
  return rows.value[Math.max(0, Math.min(rows.value.length - 1, row))].days[
    Math.max(0, Math.min(cols.value - 1, col))
  ]
}

function onItemDown(event: PointerEvent, shown: Shown) {
  if (event.button !== 0 || event.pointerType !== 'mouse' || !canEdit(shown.event.calendarId))
    return
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  Object.assign(drag, {
    item: shown,
    x: event.clientX,
    y: event.clientY,
    from: dayKey(dayAt(event)),
    target: '',
    active: false,
  })
}

function onItemMove(event: PointerEvent) {
  if (!drag.item) return
  if (!drag.active && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return
  drag.active = true
  drag.target = dayKey(dayAt(event))
}

function onItemUp(event: PointerEvent, shown: Shown) {
  const item = drag.item
  const active = drag.active
  drag.item = null
  drag.active = false
  if (!item || !active) {
    if (!item || event.pointerType === 'mouse') openDetails(shown)
    return
  }
  const from = rows.value.flatMap((r) => r.days).find((d) => dayKey(d) === drag.from)
  const to = rows.value.flatMap((r) => r.days).find((d) => dayKey(d) === drag.target)
  drag.target = ''
  if (!from || !to) return
  const days = Math.round(to.diff(from, 'days').days)
  if (days) void moveOccurrence(item, item.start.plus({ days }), item.end.plus({ days }))
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col" data-testid="month-view">
    <div class="flex shrink-0 border-b border-line bg-card">
      <div v-if="prefs.weekNumbers" class="w-8 shrink-0" />
      <div class="grid flex-1" :style="{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }">
        <div
          v-for="(name, i) in headers"
          :key="i"
          class="px-2 py-1.5 text-px-12 font-medium text-muted max-[640px]:text-center"
        >
          {{ name }}
        </div>
      </div>
    </div>
    <div class="flex min-h-0 flex-1">
      <div
        v-if="prefs.weekNumbers"
        class="grid w-8 shrink-0 border-r border-line bg-card"
        :style="{ gridTemplateRows: `repeat(${rows.length}, minmax(0, 1fr))` }"
        aria-hidden="true"
      >
        <span
          v-for="row in rows"
          :key="row.week + dayKey(row.days[0])"
          class="pt-2 text-center text-px-11 text-subtle"
          :title="`Week ${row.week}`"
        >
          {{ row.week }}
        </span>
      </div>
      <div
        ref="grid"
        class="grid min-h-0 flex-1"
        :style="{ gridTemplateRows: `repeat(${rows.length}, minmax(0, 1fr))` }"
      >
        <div
          v-for="row in rows"
          :key="dayKey(row.days[0])"
          data-week
          class="relative grid min-h-[84px] border-b border-line last:border-b-0"
          :style="{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }"
        >
          <!-- Day cells: the number, and a click on empty space adds an event. -->
          <div
            v-for="(day, col) in row.days"
            :key="dayKey(day)"
            :class="[
              'relative border-r border-line last:border-r-0',
              day.hasSame(date, 'month') ? 'bg-card' : 'bg-paper',
              drag.active && drag.target === dayKey(day) && 'shadow-[inset_0_0_0_2px_var(--brand)]',
            ]"
            :data-testid="`month-day-${dayKey(day)}`"
            @click.self="createOn(day)"
          >
            <button
              type="button"
              :class="[
                'mt-1 ml-1 inline-grid h-6 min-w-6 cursor-pointer place-items-center rounded-full px-1 text-px-12.5 hover:bg-[color-mix(in_oklab,var(--ink)_7%,var(--card))] max-[640px]:mx-auto max-[640px]:flex max-[640px]:justify-center',
                dayKey(day) === todayKey
                  ? 'bg-btn font-semibold text-btn-fg hover:bg-btn'
                  : day.hasSame(date, 'month')
                    ? 'text-ink'
                    : 'text-subtle',
              ]"
              :aria-label="`Open ${day.toFormat('cccc, MMMM d')}`"
              @click="emit('openDay', day)"
            >
              {{ day.day === 1 && !day.hasSame(date, 'month') ? day.toFormat('MMM d') : day.day }}
            </button>
            <button
              v-if="row.more[col]"
              type="button"
              class="absolute right-1 left-1 cursor-pointer truncate rounded-[5px] px-1.5 text-left text-px-12 font-medium text-muted hover:bg-paper hover:text-ink"
              :style="{ top: `${HEADER + row.limit[col] * LINE}px`, height: `${LINE - 2}px` }"
              @click="emit('openDay', day)"
            >
              +{{ row.more[col] }} more
            </button>
          </div>

          <!-- Events, placed over the cells. -->
          <button
            v-for="item in row.items"
            :key="item.shown.key + dayKey(row.days[0])"
            type="button"
            :class="[
              'absolute flex cursor-pointer touch-manipulation items-center gap-1.5 overflow-hidden px-1.5 text-left text-px-12 leading-none whitespace-nowrap select-none',
              item.bar
                ? 'event-chip font-medium'
                : 'rounded-[5px] text-ink-2 hover:bg-paper max-[640px]:event-chip max-[640px]:px-1 max-[640px]:text-px-11',
              item.bar && !item.shown.event.busy && 'event-free',
              item.bar && !item.continuesBefore && 'rounded-l-[5px]',
              item.bar && !item.continuesAfter && 'rounded-r-[5px]',
              drag.active && drag.item?.key === item.shown.key && 'opacity-40',
            ]"
            :style="{
              '--event': item.shown.color,
              'top': `${HEADER + item.lane * LINE}px`,
              'height': `${LINE - 2}px`,
              'left': `calc(${(item.startCol / cols) * 100}% + ${item.continuesBefore ? 0 : 3}px)`,
              'width': `calc(${((item.endCol - item.startCol + 1) / cols) * 100}% - ${(item.continuesBefore ? 0 : 3) + (item.continuesAfter ? 0 : 3)}px)`,
            }"
            :data-testid="`event-${item.shown.event.title}`"
            @pointerdown="onItemDown($event, item.shown)"
            @pointermove="onItemMove"
            @pointerup="onItemUp($event, item.shown)"
            @pointercancel="drag.item = null"
            @keydown.enter.prevent="openDetails(item.shown)"
          >
            <template v-if="item.bar">
              <span class="truncate">
                <span
                  v-if="!item.shown.allDay && !item.continuesBefore"
                  class="font-normal text-muted max-[640px]:hidden"
                  >{{ formatTime(item.shown.start, { short: true }) }}
                </span>
                {{ item.shown.event.title }}
              </span>
            </template>
            <template v-else>
              <span
                :class="[
                  'size-2 shrink-0 rounded-full max-[640px]:hidden',
                  !item.shown.event.busy && 'border-[1.5px] border-current bg-transparent!',
                ]"
                :style="{ backgroundColor: item.shown.color, color: item.shown.color }"
                aria-hidden="true"
              />
              <span class="shrink-0 text-muted max-[640px]:hidden">{{
                formatTime(item.shown.start, { short: true })
              }}</span>
              <span class="truncate font-medium text-ink">{{ item.shown.event.title }}</span>
            </template>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
