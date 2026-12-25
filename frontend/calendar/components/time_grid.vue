<script setup lang="ts">
/**
 * The week and day views: one column per day on a 24-hour grid, with
 * all-day and multi-day events in a strip across the top.
 *
 * - Click an empty slot (or drag across slots, with a mouse) to add an event.
 * - Drag an event to move it, or its bottom edge to change when it ends.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { DateTime } from 'luxon'
import {
  dayKey,
  formatTime,
  formatTimeRange,
  hourLabel,
  now,
  today,
  uses24h,
  zone,
} from '~/calendar/lib/time'
import {
  layoutDay,
  MIN_MINUTES,
  occurrencesIn,
  packBars,
  spansDays,
  type Placed,
  type Shown,
} from '~/calendar/lib/occurrences'
import { openDetails, openNewEvent } from '~/calendar/lib/editor'
import { moveOccurrence } from '~/calendar/lib/actions'
import { canEdit } from '~/calendar/lib/store'
import { prefs } from '~/calendar/lib/prefs'

const props = defineProps<{ days: DateTime[] }>()
const emit = defineEmits<{ openDay: [day: DateTime] }>()

const HOUR = 48 // px per hour
const SNAP = 15 // minutes
const LANE = 22
const STRIP_LANES = 3

const range = computed(() => ({
  from: props.days[0],
  to: props.days[props.days.length - 1].plus({ days: 1 }),
}))
const occurrences = computed(() => occurrencesIn(range.value.from, range.value.to))

const bars = computed(() => packBars(occurrences.value.filter(spansDays), props.days))
const stripOpen = ref(false)
const stripLanes = computed(() => Math.max(0, ...bars.value.map((b) => b.lane + 1)))
const stripShown = computed(() =>
  stripOpen.value || stripLanes.value <= STRIP_LANES ? stripLanes.value : STRIP_LANES - 1
)
const hiddenBars = computed(() => bars.value.filter((b) => b.lane >= stripShown.value).length)

const columns = computed(() =>
  props.days.map((day) => ({
    day,
    placed: layoutDay(
      occurrences.value.filter((o) => !spansDays(o)),
      day
    ),
  }))
)

/* ---------------------------------- Clock --------------------------------- */

const clock = ref(now())
let tick: ReturnType<typeof setInterval> | undefined
const nowTop = computed(() => (clock.value.hour * 60 + clock.value.minute) * (HOUR / 60))
const todayKey = computed(() => dayKey(today()))

const scroller = ref<HTMLElement | null>(null)
async function scrollToMorning() {
  await nextTick()
  if (!scroller.value) return
  const showsToday = props.days.some((d) => dayKey(d) === todayKey.value)
  const hour = showsToday ? Math.max(0, clock.value.hour - 1.5) : 7
  scroller.value.scrollTop = hour * HOUR
}
onMounted(() => {
  tick = setInterval(() => (clock.value = now()), 30_000)
  void scrollToMorning()
})
onBeforeUnmount(() => clearInterval(tick))
watch(() => dayKey(props.days[0]), scrollToMorning)

/* ------------------------------ Adding events ----------------------------- */

const columnsEl = ref<HTMLElement | null>(null)
const selection = reactive({ active: false, col: 0, from: 0, to: 0 })

function minutesAt(event: PointerEvent | MouseEvent, element: HTMLElement) {
  const rect = element.getBoundingClientRect()
  const minutes = ((event.clientY - rect.top) / HOUR) * 60
  return Math.max(0, Math.min(24 * 60, Math.floor(minutes / SNAP) * SNAP))
}

function colAt(event: PointerEvent) {
  const rect = columnsEl.value!.getBoundingClientRect()
  const col = Math.floor(((event.clientX - rect.left) / rect.width) * props.days.length)
  return Math.max(0, Math.min(props.days.length - 1, col))
}

let pressed: { x: number; y: number; col: number; minutes: number; type: string } | null = null

function onColumnDown(event: PointerEvent, col: number) {
  if (event.target !== event.currentTarget || event.button !== 0) return
  const minutes = minutesAt(event, event.currentTarget as HTMLElement)
  pressed = { x: event.clientX, y: event.clientY, col, minutes, type: event.pointerType }
  if (event.pointerType === 'mouse') {
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    Object.assign(selection, { active: true, col, from: minutes, to: minutes + SNAP })
  }
}

function onColumnMove(event: PointerEvent) {
  if (!selection.active || !pressed) return
  const minutes = minutesAt(event, event.currentTarget as HTMLElement)
  selection.from = Math.min(pressed.minutes, minutes)
  selection.to = Math.max(pressed.minutes + SNAP, minutes + (minutes >= pressed.minutes ? SNAP : 0))
}

function onColumnUp(event: PointerEvent) {
  if (!pressed) return
  const start = pressed
  pressed = null
  const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6
  const day = props.days[start.col]
  if (selection.active && moved) {
    openNewEvent({
      start: day.plus({ minutes: selection.from }),
      end: day.plus({ minutes: selection.to }),
    })
  } else if (!moved) {
    openNewEvent({ start: day.plus({ minutes: Math.floor(start.minutes / 30) * 30 }) })
  }
  selection.active = false
}

function onColumnCancel() {
  pressed = null
  selection.active = false
}

/* ------------------------------ Moving events ----------------------------- */

const drag = reactive({
  item: null as Shown | null,
  mode: 'move' as 'move' | 'resize',
  active: false,
  x: 0,
  y: 0,
  minutes: 0, // how far it moved
  days: 0,
  fromCol: 0,
  placed: null as Placed | null,
  readOnly: false,
})

function onEventDown(event: PointerEvent, placed: Placed, col: number, mode: 'move' | 'resize') {
  if (event.button !== 0) return
  event.stopPropagation()
  if (!canEdit(placed.item.event.calendarId)) {
    // View only: a press just opens it.
    Object.assign(drag, {
      item: placed.item,
      mode,
      active: false,
      x: event.clientX,
      y: event.clientY,
      minutes: 0,
      days: 0,
      fromCol: col,
      placed,
    })
    drag.readOnly = true
    return
  }
  drag.readOnly = false
  Object.assign(drag, {
    item: placed.item,
    mode,
    active: false,
    x: event.clientX,
    y: event.clientY,
    minutes: 0,
    days: 0,
    fromCol: col,
    placed,
  })
  if (event.pointerType === 'mouse')
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function onEventMove(event: PointerEvent) {
  if (!drag.item || drag.readOnly || event.pointerType !== 'mouse') return
  const dy = event.clientY - drag.y
  if (!drag.active && Math.hypot(event.clientX - drag.x, dy) < 5) return
  drag.active = true
  drag.minutes = Math.round(((dy / HOUR) * 60) / SNAP) * SNAP
  drag.days = drag.mode === 'move' ? colAt(event) - drag.fromCol : 0
}

function onEventUp() {
  const item = drag.item
  if (!item) return
  if (!drag.active) {
    openDetails(item)
  } else if (drag.mode === 'move') {
    const shift = { days: drag.days, minutes: drag.minutes }
    void moveOccurrence(item, item.start.plus(shift), item.end.plus(shift))
  } else {
    const end = DateTimeMax(
      item.end.plus({ minutes: drag.minutes }),
      item.start.plus({ minutes: SNAP })
    )
    void moveOccurrence(item, item.start, end)
  }
  drag.item = null
  drag.active = false
}

function DateTimeMax(a: DateTime, b: DateTime) {
  return a > b ? a : b
}

/** Where the dragged event would land, for the preview. */
const ghost = computed(() => {
  if (!drag.active || !drag.item || !drag.placed) return null
  const p = drag.placed
  const col = drag.fromCol + drag.days
  if (drag.mode === 'move') {
    return {
      col,
      top: p.top + drag.minutes,
      bottom: p.bottom + drag.minutes,
      start: drag.item.start.plus({ days: drag.days, minutes: drag.minutes }),
      end: drag.item.end.plus({ days: drag.days, minutes: drag.minutes }),
    }
  }
  const bottom = Math.max(p.top + SNAP, p.bottom + drag.minutes)
  return {
    col,
    top: p.top,
    bottom,
    start: drag.item.start,
    end: drag.item.end.plus({ minutes: drag.minutes }),
  }
})

const px = (minutes: number) => `${(minutes * HOUR) / 60}px`

/*
 * How much of an event fits its box (HOUR px an hour, 4px padding above
 * and below, 15px a line). Under half an hour there's room for one small
 * line with no padding: the title and start time side by side. Under
 * STACK_MINUTES one normal line: the same, padded. From there on the title,
 * the time range and, when it fits, the place stack.
 */
const LINE_MINUTES = 30
const STACK_MINUTES = 50
function fit(p: { top: number; bottom: number }): 'tight' | 'line' | 'stack' {
  const minutes = p.bottom - p.top
  if (minutes < LINE_MINUTES) return 'tight'
  if (minutes < STACK_MINUTES) return 'line'
  return 'stack'
}

/** The second time zone's hour beside each of ours (Settings → Calendar → General). */
const secondLabels = computed(() => {
  const zone2 = prefs.secondZone
  if (!zone2) return null
  const day = props.days[0]
  return Array.from({ length: 23 }, (_, i) => {
    const there = day.plus({ hours: i + 1 }).setZone(zone2)
    return there.minute ? there.toFormat(uses24h.value ? 'HH:mm' : 'h:mm a') : hourLabelAt(there)
  })
})
const hourLabelAt = (value: DateTime) =>
  uses24h.value ? value.toFormat('HH:mm') : value.toFormat('h a')
const secondShort = computed(() =>
  prefs.secondZone ? props.days[0].setZone(prefs.secondZone).toFormat('ZZZZ') : ''
)
const gutter = computed(() =>
  prefs.secondZone ? 'w-[104px] max-[640px]:w-[84px]' : 'w-14 max-[640px]:w-11'
)
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col bg-card" data-testid="time-grid">
    <!-- Day headers -->
    <div class="flex shrink-0 border-b border-line">
      <div
        :class="[
          gutter,
          'flex shrink-0 items-end justify-between px-1.5 pb-1.5 text-px-10.5 text-subtle',
        ]"
      >
        <template v-if="secondLabels">
          <span :title="prefs.secondZone ?? ''">{{ secondShort }}</span>
          <span :title="zone">{{ days[0].toFormat('ZZZZ') }}</span>
        </template>
      </div>
      <div
        class="grid flex-1"
        :style="{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }"
      >
        <button
          v-for="day in days"
          :key="dayKey(day)"
          type="button"
          class="flex cursor-pointer flex-col items-center gap-0.5 py-2 hover:bg-paper"
          :aria-label="`Open ${day.toFormat('cccc, MMMM d')}`"
          @click="emit('openDay', day)"
        >
          <span
            :class="[
              'text-px-11.5 font-medium tracking-[0.04em] uppercase',
              dayKey(day) === todayKey ? 'text-brand' : 'text-muted',
            ]"
          >
            {{ day.toFormat('ccc') }}
          </span>
          <span
            :class="[
              'inline-grid size-8 place-items-center rounded-full text-px-17',
              dayKey(day) === todayKey ? 'bg-btn font-semibold text-btn-fg' : 'text-ink',
            ]"
          >
            {{ day.day }}
          </span>
        </button>
      </div>
    </div>

    <!-- All-day and multi-day strip -->
    <div class="flex shrink-0 border-b border-line">
      <div
        :class="[
          gutter,
          'flex shrink-0 flex-col items-end justify-start pt-1.5 pr-2 text-px-11 text-subtle',
        ]"
      >
        <span>all-day</span>
        <button
          v-if="stripLanes > STRIP_LANES"
          type="button"
          class="mt-0.5 cursor-pointer text-px-11 font-medium text-muted hover:text-ink"
          @click="stripOpen = !stripOpen"
        >
          {{ stripOpen ? 'less' : `+${hiddenBars}` }}
        </button>
      </div>
      <div class="relative flex-1" :style="{ height: `${Math.max(1, stripShown) * LANE + 6}px` }">
        <div
          class="absolute inset-0 grid"
          :style="{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }"
        >
          <div
            v-for="day in days"
            :key="dayKey(day)"
            class="border-l border-line"
            @click.self="openNewEvent({ start: day, allDay: true })"
          />
        </div>
        <button
          v-for="bar in bars.filter((b) => b.lane < stripShown)"
          :key="bar.item.key"
          type="button"
          :class="[
            'event-chip absolute flex cursor-pointer items-center truncate px-1.5 text-left text-px-12 leading-none font-medium',
            !bar.item.event.busy && 'event-free',
            !bar.continuesBefore && 'rounded-l-[5px]',
            !bar.continuesAfter && 'rounded-r-[5px]',
          ]"
          :style="{
            '--event': bar.item.color,
            'top': `${3 + bar.lane * LANE}px`,
            'height': `${LANE - 2}px`,
            'left': `calc(${(bar.startCol / days.length) * 100}% + 2px)`,
            'width': `calc(${((bar.endCol - bar.startCol + 1) / days.length) * 100}% - 4px)`,
          }"
          :data-testid="`event-${bar.item.event.title}`"
          @click="openDetails(bar.item)"
        >
          <span class="truncate">
            <span v-if="!bar.item.allDay && !bar.continuesBefore" class="font-normal text-muted"
              >{{ formatTime(bar.item.start, { short: true }) }}
            </span>
            {{ bar.item.event.title }}
          </span>
        </button>
      </div>
    </div>

    <!-- The hours -->
    <div ref="scroller" class="scroll-quiet min-h-0 flex-1 overflow-y-auto">
      <div class="relative flex" :style="{ height: `${24 * HOUR}px` }">
        <div :class="[gutter, 'relative shrink-0']" aria-hidden="true">
          <span
            v-for="hour in 23"
            :key="hour"
            class="absolute right-2 -translate-y-1/2 text-px-11 whitespace-nowrap text-subtle"
            :style="{ top: `${hour * HOUR}px` }"
          >
            {{ hourLabel(hour) }}
          </span>
          <template v-if="secondLabels">
            <span
              v-for="(label, i) in secondLabels"
              :key="`z${i}`"
              class="absolute left-1.5 -translate-y-1/2 text-px-10.5 whitespace-nowrap text-subtle opacity-75"
              :style="{ top: `${(i + 1) * HOUR}px` }"
            >
              {{ label }}
            </span>
          </template>
        </div>
        <div
          ref="columnsEl"
          class="relative grid flex-1"
          :style="{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }"
        >
          <div
            v-for="(column, col) in columns"
            :key="dayKey(column.day)"
            class="relative touch-pan-y border-l border-line select-none"
            :style="{
              backgroundImage: `repeating-linear-gradient(to bottom, var(--line) 0, var(--line) 1px, transparent 1px, transparent ${HOUR}px)`,
            }"
            :data-testid="`day-column-${dayKey(column.day)}`"
            @pointerdown="onColumnDown($event, col)"
            @pointermove="onColumnMove"
            @pointerup="onColumnUp"
            @pointercancel="onColumnCancel"
          >
            <!-- A slot being picked with the mouse -->
            <div
              v-if="selection.active && selection.col === col"
              class="pointer-events-none absolute inset-x-1 z-10 rounded-[6px] border border-brand bg-[color-mix(in_oklab,var(--brand)_18%,transparent)] px-1.5 py-1 text-px-11.5 font-medium text-brand-deep"
              :style="{ top: px(selection.from), height: px(selection.to - selection.from) }"
            >
              {{
                formatTimeRange(
                  column.day.plus({ minutes: selection.from }),
                  column.day.plus({ minutes: selection.to })
                )
              }}
            </div>

            <button
              v-for="p in column.placed"
              :key="p.item.key"
              type="button"
              :class="[
                'event-chip group @container absolute flex cursor-pointer overflow-hidden rounded-[6px] pr-1 pl-2 text-left',
                fit(p) === 'tight'
                  ? 'items-center gap-1.5 leading-none'
                  : fit(p) === 'line'
                    ? 'items-start gap-1.5 py-1 leading-tight'
                    : 'flex-col py-1 leading-tight',
                !p.item.event.busy && 'event-free',
                drag.active && drag.item?.key === p.item.key && 'opacity-40',
              ]"
              :style="{
                '--event': p.item.color,
                'top': px(p.top),
                'height': `calc(${px(p.bottom - p.top)} - 1px)`,
                'left': `calc(${p.left * 100}% + 1px)`,
                'width': `calc(${p.width * 100}% - 3px)`,
              }"
              :data-testid="`event-${p.item.event.title}`"
              @pointerdown="onEventDown($event, p, col, 'move')"
              @pointermove="onEventMove"
              @pointerup="onEventUp"
              @pointercancel="drag.item = null"
              @keydown.enter.prevent="openDetails(p.item)"
            >
              <span
                :class="[
                  'min-w-0 truncate font-semibold',
                  fit(p) === 'tight' ? 'text-px-11' : 'text-px-12',
                ]"
                >{{ p.item.event.title }}</span
              >
              <!-- Short events keep their time on the title's line, room allowing -->
              <span
                v-if="fit(p) !== 'stack'"
                :class="[
                  'hidden shrink-0 text-muted @min-[8.5rem]:inline',
                  fit(p) === 'tight' ? 'text-px-11' : 'text-px-11.5 leading-[15px]',
                ]"
                >{{ formatTime(p.item.start, { short: true }) }}</span
              >
              <span v-else class="truncate text-px-11.5 text-muted">
                {{ formatTimeRange(p.item.start, p.item.end) }}
              </span>
              <span
                v-if="fit(p) === 'stack' && p.bottom - p.top >= 70 && p.item.event.location"
                class="truncate text-px-11.5 text-muted"
              >
                {{ p.item.event.location }}
              </span>
              <span
                v-if="canEdit(p.item.event.calendarId)"
                :class="[
                  'absolute inset-x-0 bottom-0 cursor-ns-resize opacity-0 group-hover:opacity-100 pointer-coarse:hidden',
                  // A short event's handle stays thin, so the middle still moves it.
                  fit(p) === 'tight' ? 'h-1' : 'h-2',
                ]"
                aria-hidden="true"
                @pointerdown="onEventDown($event, p, col, 'resize')"
              >
                <span
                  v-if="fit(p) !== 'tight'"
                  class="mx-auto mt-1 block h-[3px] w-6 rounded-full bg-current opacity-40"
                />
              </span>
            </button>

            <!-- Where a dragged event would land -->
            <div
              v-if="ghost && ghost.col === col && drag.item"
              :class="[
                'event-chip pointer-events-none absolute inset-x-1 z-20 flex overflow-hidden rounded-[6px] px-1.5 text-px-11.5 font-semibold shadow-[0_8px_20px_-8px_rgba(0,0,0,0.35)]',
                ghost.bottom - ghost.top < STACK_MINUTES
                  ? 'items-center gap-1.5 leading-none'
                  : 'flex-col py-1',
              ]"
              :style="{
                '--event': drag.item.color,
                'top': px(ghost.top),
                'height': px(Math.max(MIN_MINUTES, ghost.bottom - ghost.top)),
              }"
            >
              <span class="min-w-0 truncate">{{ drag.item.event.title }}</span>
              <span class="shrink-0 font-normal text-muted">{{
                ghost.bottom - ghost.top < STACK_MINUTES
                  ? formatTime(ghost.start, { short: true })
                  : formatTimeRange(ghost.start, ghost.end)
              }}</span>
            </div>

            <!-- Now -->
            <div
              v-if="dayKey(column.day) === todayKey"
              class="pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-danger"
              :style="{ top: `${nowTop}px` }"
              aria-hidden="true"
            >
              <span class="absolute -top-[4px] -left-[5px] size-2.5 rounded-full bg-danger" />
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
