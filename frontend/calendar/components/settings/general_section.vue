<script setup lang="ts">
/** How the calendar works: on every device, and on this one. */
import { computed } from 'vue'
import Section from '~/components/section.vue'
import { TIMED_REMINDERS } from '~/calendar/lib/editor'
import { prefs } from '~/calendar/lib/prefs'
import { updateSettings, user } from '~/calendar/lib/store'
import { clock, deviceZone, minutesToText, zone } from '~/calendar/lib/time'
import { field, menu } from '~/styles'

const zones = (() => {
  try {
    return Intl.supportedValuesOf('timeZone')
  } catch {
    return [deviceZone, 'UTC']
  }
})()

const reminder = computed({
  get: () =>
    user.value?.defaultReminder === null ? 'none' : String(user.value?.defaultReminder ?? 10),
  set: (value: string) =>
    updateSettings({ defaultReminder: value === 'none' ? null : Number(value) }),
})

const durations = [15, 30, 45, 60, 90, 120]
</script>

<template>
  <div>
    <Section title="Calendar" description="These apply on every device you use.">
      <label :class="field.wrapper">
        <span :class="field.label">Time zone</span>
        <select
          :value="user?.timeZone"
          :class="field.input"
          name="timeZone"
          data-testid="time-zone"
          @change="updateSettings({ timeZone: ($event.target as HTMLSelectElement).value })"
        >
          <option v-for="z in zones" :key="z" :value="z">{{ z.replaceAll('_', ' ') }}</option>
        </select>
        <span v-if="user && user.timeZone !== deviceZone" :class="field.hint">
          This device is in {{ deviceZone.replaceAll('_', ' ') }}.
          <button
            type="button"
            class="cursor-pointer underline underline-offset-3 hover:text-ink"
            @click="updateSettings({ timeZone: deviceZone })"
          >
            Use it
          </button>
        </span>
      </label>
      <label :class="field.wrapper">
        <span :class="field.label">Week starts on</span>
        <select
          :value="user?.weekStart"
          :class="field.input"
          name="weekStart"
          @change="
            updateSettings({ weekStart: Number(($event.target as HTMLSelectElement).value) })
          "
        >
          <option :value="0">Sunday</option>
          <option :value="1">Monday</option>
          <option :value="6">Saturday</option>
        </select>
      </label>
      <label :class="field.wrapper">
        <span :class="field.label">Reminder for new events</span>
        <select v-model="reminder" :class="field.input" name="defaultReminder">
          <option value="none">None</option>
          <option v-for="m in TIMED_REMINDERS" :key="m" :value="String(m)">
            {{ m === 0 ? 'At the start' : `${minutesToText(m)} before` }}
          </option>
        </select>
      </label>
      <label :class="field.wrapper">
        <span :class="field.label">Length of new events</span>
        <select
          :value="user?.defaultDuration"
          :class="field.input"
          name="defaultDuration"
          @change="
            updateSettings({ defaultDuration: Number(($event.target as HTMLSelectElement).value) })
          "
        >
          <option v-for="m in durations" :key="m" :value="m">{{ minutesToText(m) }}</option>
        </select>
      </label>
    </Section>

    <Section title="Clock" description="How times show on this device.">
      <div :class="menu.segmented" role="group" aria-label="Clock">
        <button
          type="button"
          :class="menu.segment"
          :aria-pressed="clock === 'system'"
          @click="clock = 'system'"
        >
          System
        </button>
        <button
          type="button"
          :class="menu.segment"
          :aria-pressed="clock === '12'"
          @click="clock = '12'"
        >
          12-hour
        </button>
        <button
          type="button"
          :class="menu.segment"
          :aria-pressed="clock === '24'"
          @click="clock = '24'"
        >
          24-hour
        </button>
      </div>
    </Section>

    <Section title="Calendar grid" description="Kept on this device.">
      <label class="flex cursor-pointer items-center gap-3 text-sm">
        <input
          v-model="prefs.weekNumbers"
          type="checkbox"
          class="size-4 accent-[var(--btn)]"
          data-testid="pref-week-numbers"
        />
        Show week numbers
      </label>
      <label class="flex cursor-pointer items-center gap-3 text-sm">
        <input
          v-model="prefs.hideWeekends"
          type="checkbox"
          class="size-4 accent-[var(--btn)]"
          data-testid="pref-hide-weekends"
        />
        Hide weekends in the month and week views
      </label>
      <label :class="field.wrapper">
        <span :class="field.label">Second time zone</span>
        <select v-model="prefs.secondZone" :class="field.input" data-testid="pref-second-zone">
          <option :value="null">None</option>
          <option v-for="z in zones.filter((x) => x !== zone)" :key="z" :value="z">
            {{ z.replaceAll('_', ' ') }}
          </option>
        </select>
        <span :class="field.hint">Shown beside the hours in the week and day views.</span>
      </label>
    </Section>
  </div>
</template>
