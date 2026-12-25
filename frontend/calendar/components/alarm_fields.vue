<script setup lang="ts">
/**
 * The alarm settings form: on or off, when to ring
 * (several times for cascading alarms), tone, volume, gradually louder,
 * snooze and, for one event or series, its own title.
 *
 * With `fallback`, every field can also follow it ("Calendar default"):
 * an unset field in `modelValue` means "follow". Without, every field is set.
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { Play, Plus, Square, X } from '@lucide/vue'
import {
  MAX_LEAD_TIMES,
  SNOOZE_CHOICES,
  SOUNDS,
  SOUND_NAMES,
  VOLUMES,
  VOLUME_NAMES,
  leadTimesSummary,
  normalizeLeadTimes,
  snoozeName,
  type AlarmSettings,
  type ResolvedAlarm,
} from '@shared/calendar/alarms'
import { playTone, stopTone } from '~/calendar/lib/alarm_sound'
import { button, field, iconButton, menu } from '~/styles'

const props = defineProps<{
  /** What follows when a field is unset (the calendar's or series' settings). */
  fallback?: ResolvedAlarm
  fallbackName?: string
  /** For the label field's placeholder. */
  eventTitle?: string
  /** Own calendars: an empty list means "only the events' own reminders". */
  allowNoTimes?: boolean
}>()
const model = defineModel<AlarmSettings>({ required: true })

const inherits = computed(() => !!props.fallback)
const defaultName = computed(() => props.fallbackName ?? 'Calendar default')

const effective = computed(() => ({
  enabled: model.value.enabled ?? props.fallback?.enabled ?? true,
  leadTimes: model.value.leadTimes ?? props.fallback?.leadTimes ?? [],
  sound: model.value.sound ?? props.fallback?.sound ?? 'system',
  volume: model.value.volume ?? props.fallback?.volume ?? 'full',
  escalates: model.value.escalates ?? props.fallback?.escalates ?? true,
  snooze: model.value.snooze ?? props.fallback?.snooze ?? 0,
}))

function set<K extends keyof AlarmSettings>(key: K, value: AlarmSettings[K] | undefined) {
  const next = { ...model.value }
  if (value === undefined) delete next[key]
  else next[key] = value
  model.value = next
}

/* ------------------------------- Ring times ------------------------------- */

const usesDefaultTimes = computed(() => inherits.value && model.value.leadTimes === undefined)

function toggleDefaultTimes(useDefault: boolean) {
  set(
    'leadTimes',
    useDefault
      ? undefined
      : [...(props.fallback?.leadTimes.length ? props.fallback.leadTimes : [5])]
  )
}

function setTime(index: number, value: number) {
  const times = [...effective.value.leadTimes]
  times[index] = Math.max(0, Math.min(1440, Math.round(Number.isFinite(value) ? value : 0)))
  set('leadTimes', times)
}

function addTime() {
  const times = effective.value.leadTimes
  const next = [0, 5, 10, 15, 30, 60].find((m) => !times.includes(m)) ?? 0
  set('leadTimes', [...times, next])
}

function removeTime(index: number) {
  set(
    'leadTimes',
    effective.value.leadTimes.filter((_, i) => i !== index)
  )
}

const ringsAt = computed(() => {
  const times = normalizeLeadTimes(effective.value.leadTimes)
  return times.length ? leadTimesSummary(times) : null
})

/* --------------------------------- Preview -------------------------------- */

const previewing = ref(false)
let previewTimer: ReturnType<typeof setTimeout> | undefined
function preview() {
  if (previewing.value) return stopPreview()
  previewing.value = true
  void playTone(effective.value.sound, effective.value.volume, {
    escalates: effective.value.escalates,
    seconds: 6,
  })
  previewTimer = setTimeout(() => (previewing.value = false), 6000)
}
function stopPreview() {
  clearTimeout(previewTimer)
  previewing.value = false
  stopTone()
}
onBeforeUnmount(stopPreview)

const onOff = (value: boolean) => (value ? 'On' : 'Off')
</script>

<template>
  <div class="flex flex-col gap-5">
    <label class="flex cursor-pointer items-center gap-3 text-sm font-medium">
      <input
        type="checkbox"
        class="size-4 accent-[var(--btn)]"
        :checked="effective.enabled"
        data-testid="alarm-enabled"
        @change="set('enabled', ($event.target as HTMLInputElement).checked)"
      />
      Alarm
    </label>

    <template v-if="effective.enabled">
      <div :class="field.wrapper">
        <span :class="field.label">When to ring</span>
        <label v-if="inherits" class="flex cursor-pointer items-center gap-3 text-sm">
          <input
            type="checkbox"
            class="size-4 accent-[var(--btn)]"
            :checked="usesDefaultTimes"
            data-testid="alarm-default-times"
            @change="toggleDefaultTimes(($event.target as HTMLInputElement).checked)"
          />
          <span>
            {{ defaultName }}
            <span class="text-muted">
              ({{ fallback?.leadTimes.length ? leadTimesSummary(fallback.leadTimes) : 'none' }})
            </span>
          </span>
        </label>
        <template v-if="!usesDefaultTimes">
          <div
            v-for="(minutes, i) in effective.leadTimes"
            :key="i"
            class="flex items-center gap-2 text-sm"
          >
            <span>Ring</span>
            <input
              type="number"
              min="0"
              max="1440"
              inputmode="numeric"
              :value="minutes"
              :class="[field.input, 'w-20 text-center']"
              :aria-label="`Alarm ${i + 1}: minutes before`"
              :data-testid="`alarm-time-${i}`"
              @change="setTime(i, ($event.target as HTMLInputElement).valueAsNumber)"
            />
            <span class="text-muted">{{
              minutes === 0 ? 'min before (at the start)' : 'min before'
            }}</span>
            <button
              v-if="effective.leadTimes.length > 1 || allowNoTimes || inherits"
              type="button"
              :class="[iconButton, 'ml-auto size-8']"
              :aria-label="`Remove alarm ${i + 1}`"
              @click="removeTime(i)"
            >
              <X :size="14" />
            </button>
          </div>
          <div>
            <button
              v-if="effective.leadTimes.length < MAX_LEAD_TIMES"
              type="button"
              :class="button({ variant: 'secondary', size: 'sm' })"
              data-testid="alarm-add-time"
              @click="addTime"
            >
              <Plus :size="14" />
              {{ effective.leadTimes.length ? 'Add another alarm' : 'Add an alarm' }}
            </button>
          </div>
        </template>
        <span :class="field.hint">
          <template v-if="ringsAt">Rings {{ ringsAt }}. </template>
          <template v-else-if="allowNoTimes">
            Rings only for events that have reminders of their own.
          </template>
          Several alarms give you cascading reminders.
        </span>
      </div>

      <label :class="field.wrapper">
        <span :class="field.label">Snooze</span>
        <select
          :value="model.snooze ?? ''"
          :class="field.input"
          data-testid="alarm-snooze"
          @change="
            set(
              'snooze',
              ($event.target as HTMLSelectElement).value === ''
                ? undefined
                : Number(($event.target as HTMLSelectElement).value)
            )
          "
        >
          <option v-if="inherits" value="">
            {{ defaultName }} ({{ snoozeName(fallback!.snooze) }})
          </option>
          <option v-for="s in SNOOZE_CHOICES" :key="s" :value="s">{{ snoozeName(s) }}</option>
        </select>
        <span :class="field.hint">“Until it starts” rings again when the event starts.</span>
      </label>

      <div class="grid grid-cols-2 gap-3 max-[520px]:grid-cols-1">
        <label :class="field.wrapper">
          <span :class="field.label">Tone</span>
          <div class="flex gap-2">
            <select
              :value="model.sound ?? ''"
              :class="[field.input, 'min-w-0 flex-1']"
              data-testid="alarm-sound"
              @change="
                set('sound', (($event.target as HTMLSelectElement).value || undefined) as any)
              "
            >
              <option v-if="inherits" value="">
                {{ defaultName }} ({{ SOUND_NAMES[fallback!.sound] }})
              </option>
              <option v-for="s in SOUNDS" :key="s" :value="s">{{ SOUND_NAMES[s] }}</option>
            </select>
            <button
              type="button"
              :class="[iconButton, 'size-10']"
              :aria-label="previewing ? 'Stop the tone' : 'Play the tone'"
              :title="previewing ? 'Stop' : 'Play'"
              data-testid="alarm-preview"
              @click="preview"
            >
              <Square v-if="previewing" :size="14" />
              <Play v-else :size="15" />
            </button>
          </div>
        </label>

        <label :class="field.wrapper">
          <span :class="field.label">Volume</span>
          <select
            v-if="inherits"
            :value="model.volume ?? ''"
            :class="field.input"
            :disabled="effective.sound === 'system'"
            @change="
              set('volume', (($event.target as HTMLSelectElement).value || undefined) as any)
            "
          >
            <option value="">{{ defaultName }} ({{ VOLUME_NAMES[fallback!.volume] }})</option>
            <option v-for="v in VOLUMES" :key="v" :value="v">{{ VOLUME_NAMES[v] }}</option>
          </select>
          <div v-else :class="menu.segmented" role="group" aria-label="Volume">
            <button
              v-for="v in VOLUMES"
              :key="v"
              type="button"
              :class="menu.segment"
              :aria-pressed="effective.volume === v"
              :disabled="effective.sound === 'system'"
              @click="set('volume', v)"
            >
              {{ VOLUME_NAMES[v] }}
            </button>
          </div>
        </label>
      </div>

      <label v-if="!inherits" class="flex cursor-pointer items-center gap-3 text-sm">
        <input
          type="checkbox"
          class="size-4 accent-[var(--btn)]"
          :checked="effective.escalates"
          :disabled="effective.sound === 'system'"
          @change="set('escalates', ($event.target as HTMLInputElement).checked)"
        />
        Gradually louder
      </label>
      <label v-else :class="field.wrapper">
        <span :class="field.label">Gradually louder</span>
        <select
          :value="model.escalates === undefined ? '' : String(model.escalates)"
          :class="field.input"
          :disabled="effective.sound === 'system'"
          @change="
            set(
              'escalates',
              ($event.target as HTMLSelectElement).value === ''
                ? undefined
                : ($event.target as HTMLSelectElement).value === 'true'
            )
          "
        >
          <option value="">{{ defaultName }} ({{ onOff(fallback!.escalates) }})</option>
          <option value="true">On</option>
          <option value="false">Off</option>
        </select>
      </label>
      <p :class="field.hint">
        Gradually louder starts at the volume above and rises to full over 20 seconds. Volume and
        gradually louder don't apply to the system default tone. On Android the tone's volume
        follows the phone's notification volume.
      </p>

      <label v-if="eventTitle !== undefined" :class="field.wrapper">
        <span :class="field.label">Alarm title</span>
        <input
          :value="model.label ?? ''"
          :class="field.input"
          :placeholder="eventTitle"
          maxlength="100"
          data-testid="alarm-label"
          @input="set('label', ($event.target as HTMLInputElement).value || undefined)"
        />
        <span :class="field.hint">Shown on the alarm instead of the event's title.</span>
      </label>
    </template>
  </div>
</template>
