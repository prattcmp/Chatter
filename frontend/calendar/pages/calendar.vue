<script setup lang="ts">
/**
 * The calendar: a sidebar (new event, the small month, calendars) and the
 * chosen view. The view and day live in the URL (/calendar/week/2027-03-01),
 * so back and forward work and a link opens the same place.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { DateTime } from 'luxon'
import ViewPicker from '~/calendar/components/view_picker.vue'
import { ChevronLeft, ChevronRight, PanelLeftClose, PanelLeftOpen, Plus, Search } from '@lucide/vue'
import AppLayout from '~/layouts/app.vue'
import Dialogs from '~/calendar/components/dialogs.vue'
import Invitations from '~/calendar/components/invitations.vue'
import SyncStatus from '~/calendar/components/sync_status.vue'
import { onReselect } from '~/lib/areas'
import AlarmBanner from '~/calendar/components/alarm_banner.vue'
import MiniMonth from '~/calendar/components/mini_month.vue'
import CalendarList from '~/calendar/components/calendar_list.vue'
import MonthView from '~/calendar/components/month_view.vue'
import TimeGrid from '~/calendar/components/time_grid.vue'
import AgendaView from '~/calendar/components/agenda_view.vue'
import YearView from '~/calendar/components/year_view.vue'
import QuickAdd from '~/calendar/components/quick_add.vue'
import ShortcutsHelp from '~/calendar/components/shortcuts_help.vue'
import { isWeekend, prefs } from '~/calendar/lib/prefs'
import EventDetails from '~/calendar/components/event_details.vue'
import EventEditor from '~/calendar/components/event_editor.vue'
import { VIEWS, VIEW_LABELS, type View } from '~/calendar/lib/views'
import { openNewEvent, ui } from '~/calendar/lib/editor'
import { question } from '~/calendar/lib/dialogs'
import { dayKey, fromDayKey, startOfWeek, today } from '~/calendar/lib/time'
import { button, drawerButton, iconButton, menu } from '~/styles'

defineOptions({ layout: AppLayout })

const route = useRoute()
const router = useRouter()

const VIEW_KEY = 'calendar.view'
const phoneQuery = window.matchMedia('(max-width: 720px)')
const phone = ref(phoneQuery.matches)
const isPhone = () => phone.value
const onWidth = () => (phone.value = phoneQuery.matches)
phoneQuery.addEventListener('change', onWidth)
onBeforeUnmount(() => phoneQuery.removeEventListener('change', onWidth))

/** An icon button without its border, for the arrows. */
const plainIconButton = iconButton.replace('border border-line ', '')

function savedView(): View {
  try {
    const value = localStorage.getItem(VIEW_KEY) as View | null
    if (value && VIEWS.includes(value)) return value
  } catch {
    // Fall through to the default.
  }
  return isPhone() ? 'agenda' : 'month'
}

const view = computed<View>(() => (route.params.view as View) || savedView())
const date = computed(() => fromDayKey(route.params.date as string | undefined))

watch(view, (value) => {
  try {
    localStorage.setItem(VIEW_KEY, value)
  } catch {
    // Not remembered; fine.
  }
})

function go(nextView: View, day: DateTime, replace = false) {
  const to = { name: 'calendar', params: { view: nextView, date: dayKey(day) } }
  void (replace ? router.replace(to) : router.push(to))
}

/** Days the week, 3-day and day views show. */
const days = computed(() => {
  if (view.value === 'day') return [date.value]
  if (view.value === '3day')
    return Array.from({ length: 3 }, (_, i) => date.value.plus({ days: i }))
  const first = startOfWeek(date.value)
  const week = Array.from({ length: 7 }, (_, i) => first.plus({ days: i }))
  return prefs.hideWeekends ? week.filter((d) => !isWeekend(d.weekday)) : week
})

const STEP: Record<View, Record<string, number>> = {
  'year': { years: 1 },
  '3day': { days: 3 },
  'month': { months: 1 },
  'week': { weeks: 1 },
  'day': { days: 1 },
  'agenda': { days: 30 },
}

function step(direction: 1 | -1) {
  const amount = Object.fromEntries(
    Object.entries(STEP[view.value]).map(([k, v]) => [k, v * direction])
  )
  go(view.value, date.value.plus(amount), true)
}

/** "Mar 1 – 7, 2027", "Feb 28 – Mar 6, 2027" or across years. */
function spanTitle(first: DateTime, last: DateTime) {
  if (first.hasSame(last, 'month'))
    return `${first.toFormat('MMM d')} – ${last.toFormat('d, yyyy')}`
  if (first.hasSame(last, 'year'))
    return `${first.toFormat('MMM d')} – ${last.toFormat('MMM d, yyyy')}`
  return `${first.toFormat('MMM d, yyyy')} – ${last.toFormat('MMM d, yyyy')}`
}

const title = computed(() => {
  const d = date.value
  const first = days.value[0]
  const last = days.value[days.value.length - 1]
  switch (view.value) {
    case 'year':
      return d.toFormat('yyyy')
    case 'month':
      return d.toFormat('MMMM yyyy')
    case 'day':
      return d.toFormat('cccc, MMMM d, yyyy')
    case 'agenda':
      return `From ${d.toFormat('MMM d, yyyy')}`
    case '3day':
      return spanTitle(first, last)
    case 'week': {
      const week = (days.value.find((x) => x.weekday === 4) ?? first).weekNumber
      return `${spanTitle(first, last)}${prefs.weekNumbers ? ` · Week ${week}` : ''}`
    }
  }
  return ''
})
const shortTitle = computed(() => {
  const d = date.value
  if (view.value === 'day') return d.toFormat('ccc, MMM d')
  if (view.value === 'year') return d.toFormat('yyyy')
  if (view.value === 'week' || view.value === '3day') {
    const [first, last] = [days.value[0], days.value[days.value.length - 1]]
    return `${first.toFormat('MMM d')}–${last.toFormat(first.hasSame(last, 'month') ? 'd' : 'MMM d')}`
  }
  return d.toFormat('MMM yyyy')
})

watch(title, (value) => (document.title = `${value} · Calendar`), { immediate: true })

/** Highlighted in the small month: the week or month on screen. */
const miniRange = computed(() => {
  if (view.value === 'week' || view.value === '3day') {
    return { start: days.value[0], end: days.value[days.value.length - 1].plus({ days: 1 }) }
  }
  return { start: undefined, end: undefined }
})

/* --------------------------------- Sidebar -------------------------------- */

const COLLAPSED_KEY = 'calendar.sidebar.collapsed'
const collapsed = ref(false)
const drawerOpen = ref(false)
try {
  collapsed.value = localStorage.getItem(COLLAPSED_KEY) === '1'
} catch {
  // Default to open.
}

function toggleSidebar() {
  if (isPhone()) {
    drawerOpen.value = !drawerOpen.value
    return
  }
  collapsed.value = !collapsed.value
  try {
    localStorage.setItem(COLLAPSED_KEY, collapsed.value ? '1' : '0')
  } catch {
    // Not remembered; fine.
  }
}

/** Whether the calendars show: the sidebar, or a phone's drawer. */
const sidebarShown = computed(() => (phone.value ? drawerOpen.value : !collapsed.value))

function pickDay(day: DateTime) {
  drawerOpen.value = false
  go(view.value === 'year' ? 'day' : view.value, day)
}

const quickAdd = ref<InstanceType<typeof QuickAdd> | null>(null)
const showShortcuts = ref(false)

function focusQuickAdd() {
  if (isPhone()) drawerOpen.value = true
  else if (collapsed.value) toggleSidebar()
  setTimeout(() => quickAdd.value?.focus(), 220)
}

function newEvent() {
  drawerOpen.value = false
  const base = view.value === 'day' || !date.value.hasSame(today(), 'day') ? date.value : undefined
  openNewEvent(base ? { start: base.set({ hour: 9 }) } : {})
}

/* ------------------------------- Shortcuts ------------------------------- */

function onKeydown(event: KeyboardEvent) {
  if (event.metaKey || event.ctrlKey || event.altKey || ui.editor || ui.details || question.value)
    return
  if (showShortcuts.value) return
  const target = event.target as HTMLElement
  if (target.closest('input, textarea, select, [contenteditable]')) return
  const keys: Record<string, () => void> = {
    't': () => go(view.value, today(), true),
    'y': () => go('year', date.value),
    'x': () => go('3day', date.value),
    'q': focusQuickAdd,
    '?': () => (showShortcuts.value = true),
    'm': () => go('month', date.value),
    'w': () => go('week', date.value),
    'd': () => go('day', date.value),
    'a': () => go('agenda', date.value),
    'n': newEvent,
    'c': newEvent,
    '/': () => void router.push({ name: 'calendar-search' }),
    'j': () => step(1),
    'k': () => step(-1),
    'ArrowRight': () => step(1),
    'ArrowLeft': () => step(-1),
  }
  const action = keys[event.key]
  if (action) {
    event.preventDefault()
    action()
  }
}
onMounted(() => window.addEventListener('keydown', onKeydown))
// Picking the Calendar tab again goes to today.
onBeforeUnmount(onReselect('calendar', () => go(view.value, today(), true)))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

/* ------------------------- Swipe between periods ------------------------- */

let touch: { x: number; y: number; t: number } | null = null
function onTouchStart(event: TouchEvent) {
  const t = event.touches[0]
  touch = event.touches.length === 1 ? { x: t.clientX, y: t.clientY, t: Date.now() } : null
}
function onTouchEnd(event: TouchEvent) {
  if (!touch) return
  const t = event.changedTouches[0]
  const dx = t.clientX - touch.x
  const dy = t.clientY - touch.y
  const quick = Date.now() - touch.t < 600
  touch = null
  if (quick && Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 2) step(dx < 0 ? 1 : -1)
}

function openDay(day: DateTime) {
  go('day', day)
}
</script>

<template>
  <div
    class="relative flex h-[calc(100dvh-60px-env(safe-area-inset-top)-var(--banner-space)-var(--tabs-space))] w-full overflow-hidden"
  >
    <!-- Phone: tap outside the drawer to close it. -->
    <div
      v-if="drawerOpen"
      class="fixed inset-0 z-30 bg-black/30 min-[721px]:hidden"
      aria-hidden="true"
      @click="drawerOpen = false"
    />

    <aside
      id="calendar-sidebar"
      :class="[
        'scroll-quiet flex shrink-0 flex-col gap-6 overflow-y-auto border-r border-line bg-card px-4 py-5 transition-[width,translate,padding] duration-200',
        collapsed
          ? 'min-[721px]:w-0 min-[721px]:overflow-hidden min-[721px]:border-r-0 min-[721px]:px-0'
          : 'w-[280px]',
        'max-[720px]:fixed max-[720px]:inset-y-0 max-[720px]:left-0 max-[720px]:z-40 max-[720px]:w-[288px] max-[720px]:pt-[calc(20px+env(safe-area-inset-top))] max-[720px]:pb-[calc(20px+env(safe-area-inset-bottom))]',
        drawerOpen ? 'max-[720px]:translate-x-0' : 'max-[720px]:-translate-x-full',
      ]"
      aria-label="Calendars"
    >
      <button
        type="button"
        :class="button({ block: true })"
        data-testid="new-event"
        @click="newEvent"
      >
        <Plus :size="16" /> New event
      </button>
      <QuickAdd ref="quickAdd" class="-mt-3" @done="drawerOpen = false" />
      <MiniMonth
        :selected="date"
        :range-start="miniRange.start"
        :range-end="miniRange.end"
        @pick="pickDay"
      />
      <CalendarList />
      <button
        type="button"
        class="mt-auto cursor-pointer self-start text-px-11.5 text-subtle hover:text-ink max-[720px]:hidden"
        @click="showShortcuts = true"
      >
        Keyboard shortcuts <kbd>?</kbd>
      </button>
    </aside>

    <main
      class="flex min-w-0 flex-1 flex-col"
      @touchstart.passive="onTouchStart"
      @touchend="onTouchEnd"
    >
      <!-- Toolbar: one row, or on a phone the dates above the controls. -->
      <div
        class="flex shrink-0 flex-wrap items-center gap-2.5 border-b border-line bg-card px-4 py-2.5 max-[640px]:gap-2 max-[640px]:px-3"
      >
        <div class="flex min-w-0 items-center gap-2.5 max-[720px]:flex-1">
          <button
            type="button"
            :class="drawerButton"
            :aria-label="sidebarShown ? 'Hide calendars' : 'Show calendars'"
            :aria-expanded="sidebarShown"
            aria-controls="calendar-sidebar"
            data-testid="sidebar-toggle"
            @click="toggleSidebar"
          >
            <PanelLeftClose v-if="sidebarShown" :size="22" />
            <PanelLeftOpen v-else :size="22" />
          </button>
          <h1
            class="min-w-0 truncate text-px-17 font-semibold tracking-[-0.01em]"
            data-testid="calendar-title"
          >
            <span class="max-[1100px]:hidden">{{ title }}</span>
            <span class="min-[1101px]:hidden">{{ shortTitle }}</span>
          </h1>
        </div>
        <div class="flex items-center gap-2 min-[721px]:order-3 min-[721px]:ml-auto">
          <SyncStatus />
          <button
            type="button"
            :class="iconButton"
            aria-label="Search"
            title="Search (/)"
            @click="router.push({ name: 'calendar-search' })"
          >
            <Search :size="16" />
          </button>
        </div>
        <div class="h-0 basis-full min-[721px]:hidden" aria-hidden="true" />
        <div class="flex items-center gap-2.5 min-[721px]:order-2">
          <button
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            data-testid="today"
            @click="go(view, today(), true)"
          >
            Today
          </button>
          <div class="flex">
            <button
              type="button"
              :class="plainIconButton"
              aria-label="Previous"
              data-testid="prev"
              @click="step(-1)"
            >
              <ChevronLeft :size="17" />
            </button>
            <button
              type="button"
              :class="plainIconButton"
              aria-label="Next"
              data-testid="next"
              @click="step(1)"
            >
              <ChevronRight :size="17" />
            </button>
          </div>
        </div>
        <div
          :class="[menu.segmented, 'order-4 max-[1000px]:hidden']"
          role="group"
          aria-label="View"
        >
          <button
            v-for="v in VIEWS"
            :key="v"
            type="button"
            :class="menu.segment"
            :aria-pressed="view === v"
            :data-testid="`view-${v}`"
            @click="go(v, date)"
          >
            {{ VIEW_LABELS[v] }}
          </button>
        </div>
        <ViewPicker
          class="order-4 max-[720px]:ml-auto min-[1001px]:hidden"
          :view="view"
          @pick="go($event, date)"
        />
      </div>

      <Invitations />
      <AlarmBanner />

      <YearView
        v-if="view === 'year'"
        :date="date"
        @open-day="openDay"
        @open-month="go('month', $event)"
      />
      <MonthView v-else-if="view === 'month'" :date="date" @open-day="openDay" />
      <TimeGrid
        v-else-if="view === 'week' || view === '3day' || view === 'day'"
        :days="days"
        @open-day="openDay"
      />
      <AgendaView v-else :date="date" @open-day="openDay" />
    </main>

    <!-- Phone: a button for a new event, clear of the home indicator. -->
    <button
      type="button"
      class="fixed right-5 bottom-[calc(20px+var(--safe-bottom)+var(--tabs-space))] z-20 inline-grid size-14 cursor-pointer place-items-center rounded-full bg-btn text-btn-fg shadow-[0_12px_28px_-10px_rgba(58,26,134,0.65)] active:scale-95 min-[721px]:hidden"
      aria-label="New event"
      @click="newEvent"
    >
      <Plus :size="24" />
    </button>

    <EventDetails v-if="ui.details" />
    <Dialogs />
    <ShortcutsHelp v-if="showShortcuts" @close="showShortcuts = false" />
    <EventEditor v-if="ui.editor" :key="ui.editor.eventId ?? 'new'" />
  </div>
</template>

<style scoped>
kbd {
  font-family: var(--font-mono);
  font-size: 0.92em;
  padding: 0 0.3em;
  border: 1px solid var(--line-2);
  border-radius: 4px;
}
</style>
