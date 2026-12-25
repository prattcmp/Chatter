<script setup lang="ts">
/**
 * Settings → Calendar → Alarms: whether alarms can ring, the
 * countdown, each calendar's alarm settings, and every alarm in the next
 * 7 days, where one event's alarm can be changed or turned off.
 */
import { computed, onMounted, ref } from 'vue'
import { toast } from 'vue-sonner'
import { AlarmClock, Bell, BellOff, ChevronRight, Repeat, SlidersHorizontal } from '@lucide/vue'
import Section from '~/components/section.vue'
import AlarmDialog from '~/calendar/components/alarm_dialog.vue'
import {
  alarmKit,
  allowNotifications,
  permission,
  reschedule,
  upcomingAlarms,
  type Upcoming,
} from '~/calendar/lib/alarms'
import { playTone } from '~/calendar/lib/alarm_sound'
import { alarmSettingFor, calendars, store } from '~/calendar/lib/store'
import { isNative } from '~/calendar/lib/http'
import { prefs } from '~/calendar/lib/prefs'
import { formatTime } from '~/calendar/lib/time'
import {
  SOUND_NAMES,
  calendarDefaults,
  leadTimesSummary,
  resolveAlarm,
} from '@shared/calendar/alarms'
import { button } from '~/styles'

onMounted(reschedule)

const editing = ref<{ calendarId: string; occurrence?: Upcoming['occurrence'] } | null>(null)

/** Each calendar's alarm settings, in a line. */
const calendarRows = computed(() =>
  calendars.value.map((c) => {
    const saved = alarmSettingFor({ calendarId: c.id })?.settings
    const settings = { ...calendarDefaults(c.subscribed), ...saved }
    const times = settings.leadTimes.length
      ? leadTimesSummary(settings.leadTimes)
      : 'at each event’s reminders'
    return {
      calendar: c,
      enabled: settings.enabled,
      summary: settings.enabled ? `${times} · ${SOUND_NAMES[settings.sound]}` : 'Alarms off',
    }
  })
)

const upcoming = computed(() => {
  void store.alarmSettings
  void store.events
  return upcomingAlarms(7)
})

const groups = computed(() => {
  const days = new Map<string, Upcoming[]>()
  for (const u of upcoming.value) {
    const key = u.occurrence.start.toISODate()!
    days.set(key, [...(days.get(key) ?? []), u])
  }
  return [...days.entries()].map(([, items]) => ({
    label: items[0].occurrence.start.toFormat('cccc, LLL d'),
    items,
  }))
})

function ringsText(u: Upcoming) {
  if (!u.alarm.enabled) return `Alarm off · starts ${formatTime(u.occurrence.start)}`
  const future = u.times.filter((t) => +t > Date.now())
  if (!future.length) return `Alarm time passed · starts ${formatTime(u.occurrence.start)}`
  const first = u.occurrence.allDay ? future[0].toFormat('ccc, h:mm a') : formatTime(future[0])
  return future.length > 1 ? `${first} · ${future.length} alarms` : first
}

async function allow() {
  const result = await allowNotifications()
  if (result === 'granted') toast.success('Notifications are on')
}

/** Rings a test alarm in a few seconds, with the first calendar's tone. */
function tryIt() {
  const c = calendars.value[0]
  const s = resolveAlarm({
    calendar: c ? alarmSettingFor({ calendarId: c.id })?.settings : undefined,
    reminders: [],
    allDay: false,
    subscribed: !!c?.subscribed,
  })
  void playTone(s.sound, s.volume, { escalates: s.escalates, seconds: 8 })
}
</script>

<template>
  <div>
    <Section
      title="Alarms"
      :description="
        isNative
          ? 'Alarms ring before your events, even when the app is closed.'
          : 'On a computer, alarms ring while Chatter is open. The iPhone app rings even when it’s closed.'
      "
    >
      <div class="flex flex-wrap items-center gap-3 text-sm" data-testid="alarm-permission-status">
        <template v-if="alarmKit === 'authorized'">
          <Bell :size="16" class="text-ok" aria-hidden="true" />
          <span class="text-ok">Alarms ring like the Clock app's, even in Silent mode.</span>
        </template>
        <template v-else-if="alarmKit === 'denied'">
          <BellOff :size="16" class="text-danger" aria-hidden="true" />
          <span class="text-muted">
            Alarms are off for Chatter, so they come as notifications that Silent mode can mute.
            Allow Alarms for Chatter in your iPhone's Settings to have them ring like the Clock app.
          </span>
        </template>
        <template v-else-if="permission === 'granted'">
          <Bell :size="16" class="text-ok" aria-hidden="true" />
          <span class="text-ok">Notifications are on.</span>
        </template>
        <template v-else-if="permission === 'denied'">
          <BellOff :size="16" class="text-danger" aria-hidden="true" />
          <span class="text-muted">
            {{
              isNative
                ? 'Notifications are off for Chatter, so alarms can’t ring. Turn them on in your phone’s Settings.'
                : 'Notifications are blocked for this site in your browser’s settings. Alarms show inside the page instead.'
            }}
          </span>
        </template>
        <template v-else-if="permission === 'unsupported'">
          <span class="text-muted">
            This browser can’t show notifications. Alarms show inside the page instead.
          </span>
        </template>
        <button
          v-else
          type="button"
          :class="button({ variant: 'secondary' })"
          data-testid="allow-notifications"
          @click="allow"
        >
          Turn on notifications
        </button>
      </div>
      <label class="flex cursor-pointer items-center gap-3 text-sm">
        <input
          v-model="prefs.countdown"
          type="checkbox"
          class="size-4 accent-[var(--btn)]"
          data-testid="pref-countdown"
        />
        Show a countdown in the app for the 15 minutes before an alarm
      </label>
      <div>
        <button type="button" :class="button({ variant: 'secondary', size: 'sm' })" @click="tryIt">
          <AlarmClock :size="14" /> Play the alarm tone
        </button>
      </div>
    </Section>

    <Section
      title="Calendars"
      description="Each calendar's alarms: when they ring, the tone, volume and snooze. Yours alone, even on shared calendars."
    >
      <ul class="flex flex-col divide-y divide-line rounded-card border border-line">
        <li v-for="row in calendarRows" :key="row.calendar.id">
          <button
            type="button"
            class="flex w-full cursor-pointer items-center gap-3 px-3.5 py-3 text-left hover:bg-paper"
            :data-testid="`alarm-calendar-${row.calendar.name}`"
            @click="editing = { calendarId: row.calendar.id }"
          >
            <span
              class="size-3 shrink-0 rounded-full"
              :style="{ backgroundColor: row.calendar.color }"
              aria-hidden="true"
            />
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="truncate text-sm font-medium">{{ row.calendar.name }}</span>
              <span class="truncate text-px-12.5 text-muted">{{ row.summary }}</span>
            </span>
            <ChevronRight :size="16" class="shrink-0 text-subtle" aria-hidden="true" />
          </button>
        </li>
      </ul>
    </Section>

    <Section
      title="Next 7 days"
      description="Tap an event to change its alarm, or the alarm of every event in its series."
    >
      <p v-if="!groups.length" class="text-sm text-muted" data-testid="upcoming-empty">
        No alarms in the next 7 days.
      </p>
      <div v-for="g in groups" :key="g.label" class="flex flex-col gap-1.5">
        <h3 class="text-px-12.5 font-medium text-muted">{{ g.label }}</h3>
        <ul class="flex flex-col divide-y divide-line rounded-card border border-line">
          <li v-for="u in g.items" :key="u.occurrence.key">
            <button
              type="button"
              class="flex w-full cursor-pointer items-center gap-3 px-3.5 py-2.5 text-left hover:bg-paper"
              :class="!u.alarm.enabled && 'opacity-60'"
              data-testid="upcoming-alarm"
              @click="
                editing = { calendarId: u.occurrence.event.calendarId, occurrence: u.occurrence }
              "
            >
              <span
                class="size-3 shrink-0 rounded-full"
                :style="{ backgroundColor: u.occurrence.color }"
                aria-hidden="true"
              />
              <span class="flex min-w-0 flex-1 flex-col">
                <span class="flex items-center gap-1.5 text-sm font-medium">
                  <span class="truncate">{{ u.alarm.label ?? u.occurrence.event.title }}</span>
                  <Repeat
                    v-if="u.occurrence.recurring"
                    :size="12"
                    class="shrink-0 text-muted"
                    aria-label="Repeats"
                  />
                </span>
                <span class="truncate text-px-12.5 text-muted">{{ ringsText(u) }}</span>
              </span>
              <BellOff
                v-if="!u.alarm.enabled"
                :size="15"
                class="shrink-0 text-muted"
                aria-label="Alarm off"
              />
              <SlidersHorizontal
                v-else-if="u.alarm.customized"
                :size="15"
                class="shrink-0 text-brand"
                aria-label="Changed for this event"
              />
            </button>
          </li>
        </ul>
      </div>
    </Section>

    <AlarmDialog
      v-if="editing"
      :calendar-id="editing.calendarId"
      :occurrence="editing.occurrence"
      @close="editing = null"
    />
  </div>
</template>
