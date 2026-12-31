<script setup lang="ts">
/**
 * Search: titles, places and notes of every event on this device (the
 * whole calendar is synced, so it works offline). Coming occurrences come
 * first, then past ones, newest first.
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowLeft, MapPin, Repeat, Search } from '@lucide/vue'
import AppLayout from '~/layouts/app.vue'
import Dialogs from '~/calendar/components/dialogs.vue'
import EventDetails from '~/calendar/components/event_details.vue'
import EventEditor from '~/calendar/components/event_editor.vue'
import { expand } from '@shared/calendar/recurrence'
import { liveEvents, store } from '~/calendar/lib/store'
import { openDetails, ui } from '~/calendar/lib/editor'
import { floatingToZone, formatTime, now, zone } from '~/calendar/lib/time'
import { DateTime } from 'luxon'
import { field, iconButton } from '~/styles'

defineOptions({ layout: AppLayout })

document.title = 'Search · Calendar'
const route = useRoute()
const router = useRouter()
const query = ref(typeof route.query.q === 'string' ? route.query.q : '')
const input = ref<HTMLInputElement | null>(null)
onMounted(() => input.value?.focus())

watch(query, (q) => void router.replace({ query: q ? { q } : {} }))

const YEAR_MS = 365 * 86_400_000

const results = computed(() => {
  const words = query.value.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const nowMs = now().toMillis()
  const hits = liveEvents.value.filter((e) => {
    const text = `${e.title}\n${e.location ?? ''}\n${e.description ?? ''}`.toLowerCase()
    return words.every((w) => text.includes(w))
  })
  return hits
    .map((event) => {
      // The next occurrence from now, or the last one before it.
      const next = expand(event, nowMs, nowMs + 2 * YEAR_MS)[0]
      const past = next ? null : expand(event, nowMs - 5 * YEAR_MS, nowMs).at(-1)
      const o = next ?? past
      const startMs = o ? o.start : Date.parse(event.startsAt)
      const endMs = o ? o.end : Date.parse(event.endsAt)
      const toLocal = (ms: number) =>
        event.allDay ? floatingToZone(ms) : DateTime.fromMillis(ms, { zone: zone.value })
      return {
        event,
        calendar: store.calendars[event.calendarId],
        upcoming: !!next,
        start: toLocal(startMs),
        end: toLocal(endMs),
        occurrenceStart: o?.occurrenceStart ?? event.startsAt,
        key: `${event.id}:${o?.occurrenceStart ?? event.startsAt}`,
      }
    })
    .sort((a, b) =>
      a.upcoming !== b.upcoming
        ? a.upcoming
          ? -1
          : 1
        : a.upcoming
          ? +a.start - +b.start
          : +b.start - +a.start
    )
    .slice(0, 100)
})

function open(result: (typeof results.value)[number]) {
  openDetails({ event: result.event, occurrenceStart: result.occurrenceStart, key: result.key })
}
</script>

<template>
  <div
    class="flex h-[calc(100dvh-60px-env(safe-area-inset-top)-var(--banner-space)-var(--tabs-space))] w-full flex-col overflow-hidden"
  >
    <div class="scroll-quiet min-h-0 flex-1 overflow-y-auto">
      <div class="mx-auto w-full max-w-[720px] px-5 pt-6 pb-16 max-[640px]:px-3">
        <div class="flex items-center gap-2.5">
          <button
            type="button"
            :class="iconButton"
            aria-label="Back to the calendar"
            @click="router.push({ name: 'calendar' })"
          >
            <ArrowLeft :size="16" />
          </button>
          <label class="relative flex-1">
            <span class="sr-only">Search events</span>
            <Search
              :size="16"
              class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-subtle"
            />
            <input
              ref="input"
              v-model="query"
              type="search"
              placeholder="Search titles, places and notes"
              :class="[field.input, 'w-full pl-9']"
              data-testid="search-input"
              @keydown.escape="router.push({ name: 'calendar' })"
            />
          </label>
        </div>

        <p v-if="query && !results.length" class="mt-10 text-center text-sm text-muted">
          No events match “{{ query }}”.
        </p>
        <p v-else-if="!query" class="mt-10 text-center text-sm text-muted">
          Type to search every event in your calendars.
        </p>

        <ul v-else class="mt-5 flex flex-col gap-1.5" data-testid="search-results">
          <li v-for="r in results" :key="r.key">
            <button
              type="button"
              class="event-chip flex w-full cursor-pointer items-start gap-3 rounded-ui px-3.5 py-2.5 text-left hover:brightness-[0.98] dark:hover:brightness-110"
              :style="{ '--event': r.event.color ?? r.calendar?.color }"
              @click="open(r)"
            >
              <span
                class="w-[104px] shrink-0 pt-px text-px-12.5"
                :class="r.upcoming ? 'text-ink-2' : 'text-subtle'"
              >
                {{
                  r.start.toFormat(r.start.hasSame(now(), 'year') ? 'ccc, MMM d' : 'MMM d, yyyy')
                }}
                <span v-if="!r.event.allDay" class="block text-muted">{{
                  formatTime(r.start)
                }}</span>
              </span>
              <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                <span class="flex items-center gap-1.5 text-px-14 font-semibold">
                  <span class="truncate">{{ r.event.title }}</span>
                  <Repeat
                    v-if="r.event.rrule"
                    :size="12"
                    class="shrink-0 text-muted"
                    aria-label="Repeats"
                  />
                </span>
                <span
                  v-if="r.event.location"
                  class="flex items-center gap-1 truncate text-px-12.5 text-muted"
                  ><MapPin :size="12" class="shrink-0" /> {{ r.event.location }}</span
                >
              </span>
              <span class="hidden shrink-0 pt-px text-px-12 text-subtle min-[641px]:inline">{{
                r.calendar?.name
              }}</span>
            </button>
          </li>
        </ul>
      </div>
    </div>
    <EventDetails v-if="ui.details" />
    <Dialogs />
    <EventEditor v-if="ui.editor" :key="ui.editor.eventId ?? 'new'" />
  </div>
</template>
