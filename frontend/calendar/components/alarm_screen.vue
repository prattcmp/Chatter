<script setup lang="ts">
/**
 * The alarm ringing now (lib/alarms.ts): the event, when it starts, and
 * Snooze, Dismiss, Join (for a video call) and Open.
 */
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { DateTime } from 'luxon'
import { AlarmClock, Video } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { dismiss, openRinging, ringing, snoozeRinging } from '~/calendar/lib/alarms'
import { SNOOZE_OFF, SNOOZE_UNTIL_START } from '@shared/calendar/alarms'
import { formatTime } from '~/calendar/lib/time'
import { button } from '~/styles'

const alarm = computed(() => ringing.value)
const start = computed(() => (alarm.value ? DateTime.fromISO(alarm.value.start) : null))

const snoozeLabel = computed(() => {
  const a = alarm.value
  if (!a || a.snooze === SNOOZE_OFF) return null
  return a.snooze === SNOOZE_UNTIL_START ? 'Snooze until it starts' : `Snooze ${a.snooze} min`
})

const isVideo = computed(() => {
  try {
    const host = alarm.value?.url ? new URL(alarm.value.url).hostname : ''
    return /(^|\.)(zoom\.us|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|webex\.com|whereby\.com|meet\.jit\.si)$/.test(
      host
    )
  } catch {
    return false
  }
})

function doSnooze() {
  const at = snoozeRinging()
  if (at) toast.success(`Snoozed until ${formatTime(at)}`)
}

function onKeydown(event: KeyboardEvent) {
  if (alarm.value && event.key === 'Escape') dismiss()
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <div
      v-if="alarm && start"
      class="fixed inset-0 z-[60] flex items-center justify-center bg-[rgba(10,8,21,0.55)] p-4 motion-safe:animate-[fade_0.15s_ease-out]"
      role="alertdialog"
      aria-modal="true"
      :aria-label="`Alarm: ${alarm.title}`"
      data-testid="alarm-screen"
    >
      <div
        class="flex w-full max-w-[400px] flex-col items-center gap-4 rounded-card border border-line-2 bg-card px-6 pt-8 pb-6 text-center shadow-[0_36px_80px_-30px_rgba(10,10,11,0.6)] motion-safe:animate-rise"
      >
        <span
          class="grid size-14 place-items-center rounded-full bg-[color-mix(in_oklab,var(--brand)_16%,var(--card))] text-brand motion-safe:animate-[ring_1.2s_ease-in-out_infinite]"
          aria-hidden="true"
        >
          <AlarmClock :size="28" />
        </span>
        <div>
          <h2
            class="text-px-21 leading-snug font-semibold tracking-[-0.01em] text-balance break-words"
          >
            {{ alarm.cascade ? alarm.title.replace(/ · (in .+|now)$/, '') : alarm.title }}
          </h2>
          <p class="mt-1 text-px-14 text-ink-2">
            {{ alarm.allDay ? alarm.body : `${alarm.body.split(' · ')[0]} · ${formatTime(start)}` }}
          </p>
        </div>
        <div class="flex w-full flex-col gap-2">
          <a
            v-if="alarm.url && isVideo"
            :href="alarm.url"
            target="_blank"
            rel="noopener noreferrer"
            :class="button({ block: true })"
            data-testid="alarm-join"
            @click="dismiss()"
          >
            <Video :size="15" /> Join
          </a>
          <button
            v-if="snoozeLabel"
            type="button"
            :class="
              button({ block: true, variant: alarm.url && isVideo ? 'secondary' : 'primary' })
            "
            data-testid="alarm-snooze-button"
            @click="doSnooze"
          >
            {{ snoozeLabel }}
          </button>
          <button
            type="button"
            :class="button({ block: true, variant: 'secondary' })"
            data-testid="alarm-dismiss"
            @click="dismiss()"
          >
            Dismiss
          </button>
          <button
            type="button"
            :class="button({ block: true, variant: 'ghost', size: 'sm' })"
            @click="openRinging()"
          >
            Open the event
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
