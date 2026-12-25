<script setup lang="ts">
/**
 * Above the calendar: a countdown for the 15 minutes before the next alarm
 * (Settings → Calendar → Alarms turns it off), and a
 * warning when alarms can't show because notifications are turned off.
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { DateTime } from 'luxon'
import { AlarmClock, BellOff, X } from '@lucide/vue'
import {
  COUNTDOWN_MINUTES,
  alarmKit,
  allowNotifications,
  hasAlarms,
  nextAlarms,
  permission,
} from '~/calendar/lib/alarms'
import { isNative } from '~/calendar/lib/http'
import { prefs } from '~/calendar/lib/prefs'
import { formatTime } from '~/calendar/lib/time'
import { button, iconButton } from '~/styles'

const tick = ref(Date.now())
const timer = setInterval(() => (tick.value = Date.now()), 1000)
onBeforeUnmount(() => clearInterval(timer))

const hidden = ref<number | null>(null)

const next = computed(() => {
  void tick.value
  const now = DateTime.now()
  return (
    nextAlarms.value.find(
      (a) => a.at > now && a.at.diff(now, 'minutes').minutes <= COUNTDOWN_MINUTES
    ) ?? null
  )
})

const remaining = computed(() => {
  if (!next.value) return ''
  void tick.value
  const seconds = Math.max(0, Math.round((+next.value.at - Date.now()) / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
})

const showCountdown = computed(
  () => prefs.countdown && !!next.value && hidden.value !== next.value.id
)

const blocked = computed(() => isNative && permission.value === 'denied' && hasAlarms.value)
const ask = computed(() => isNative && permission.value === 'prompt' && hasAlarms.value)
/** iOS 26: alarms aren't allowed, so they come as notifications that Silent mode can mute. */
const kitOff = computed(() => alarmKit.value === 'denied' && !blocked.value && hasAlarms.value)
</script>

<template>
  <div v-if="showCountdown || blocked || ask || kitOff" class="flex flex-col gap-2 px-4 pt-3">
    <div
      v-if="showCountdown && next"
      class="flex items-center gap-3 rounded-ui border border-line-2 bg-card px-3.5 py-2.5 text-px-13.5"
      role="status"
      data-testid="alarm-countdown"
    >
      <AlarmClock :size="16" class="shrink-0 text-brand" aria-hidden="true" />
      <span class="min-w-0 flex-1 truncate">
        <span class="font-medium">{{ next.title }}</span>
        <span class="text-muted"> · alarm at {{ formatTime(next.at) }}</span>
      </span>
      <span class="font-mono text-px-14 tabular-nums" aria-label="Time until the alarm">
        {{ remaining }}
      </span>
      <button
        type="button"
        :class="[iconButton, 'size-7']"
        aria-label="Hide the countdown"
        @click="hidden = next.id"
      >
        <X :size="13" />
      </button>
    </div>

    <div
      v-if="blocked || ask || kitOff"
      class="flex flex-wrap items-center gap-3 rounded-ui border border-[color-mix(in_oklab,var(--danger)_35%,var(--line-2))] bg-card px-3.5 py-2.5 text-px-13.5"
      role="alert"
      data-testid="alarm-permission"
    >
      <BellOff :size="16" class="shrink-0 text-danger" aria-hidden="true" />
      <span class="min-w-0 flex-1 text-pretty">
        <template v-if="ask"
          >Allow notifications so your alarms can ring when the app is closed.</template
        >
        <template v-else-if="blocked">
          Alarms can't ring because notifications are off for Chatter. Turn them on in your phone's
          Settings.
        </template>
        <template v-else>
          Alarms come as notifications, which Silent mode can mute. To have them ring like the Clock
          app, allow Alarms for Chatter in your iPhone's Settings.
        </template>
      </span>
      <button
        v-if="ask"
        type="button"
        :class="button({ size: 'sm' })"
        @click="allowNotifications()"
      >
        Allow
      </button>
    </div>
  </div>
</template>
