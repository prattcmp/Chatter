<script setup lang="ts">
/**
 * How many messages Chatter keeps for one account, across its folders:
 * "All", or any number, from a slider (logarithmic, so 10 and 50,000 are
 * both easy to reach) or typed exactly (269, say). Shows roughly how much
 * space that is, against the synced-mail cap.
 */
import { computed } from 'vue'
import { field } from '~/styles'

const model = defineModel<number | null>({ required: true })
const props = defineProps<{
  /** Average bytes per message kept so far (null: not known yet). */
  averageBytes: number | null
  /** The synced-mail cap in bytes (null: none, as on this computer). */
  capBytes: number | null
}>()

const MIN = 10
const MAX = 50_000
const STEPS = 1000

/** The slider's place for a number, and back (rounded to a tidy number). */
const toStep = (value: number) =>
  Math.round(
    (STEPS * (Math.log10(Math.min(Math.max(value, MIN), MAX)) - Math.log10(MIN))) /
      (Math.log10(MAX) - Math.log10(MIN))
  )
function fromStep(step: number) {
  const raw = 10 ** (Math.log10(MIN) + (step / STEPS) * (Math.log10(MAX) - Math.log10(MIN)))
  const tidy = raw < 100 ? 5 : raw < 1000 ? 10 : raw < 10_000 ? 100 : 500
  return Math.max(MIN, Math.round(raw / tidy) * tidy)
}

const all = computed({
  get: () => model.value === null,
  set: (value: boolean) => (model.value = value ? null : 1000),
})
const step = computed({
  get: () => toStep(model.value ?? MAX),
  set: (value: number) => (model.value = fromStep(Number(value))),
})
function typed(event: Event) {
  const value = Math.floor(Number((event.target as HTMLInputElement).value))
  if (Number.isFinite(value) && value >= 1) model.value = Math.min(value, 10_000_000)
}

function size(bytes: number) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`
}
const estimate = computed(() =>
  model.value !== null && props.averageBytes ? model.value * props.averageBytes : null
)
const overCap = computed(
  () => estimate.value !== null && props.capBytes !== null && estimate.value > props.capBytes
)
const check = 'size-4 accent-[var(--btn)]'
</script>

<template>
  <div :class="field.wrapper" data-testid="keep-count">
    <span :class="field.label">Keep in Chatter</span>
    <div class="flex items-center gap-3">
      <input
        v-model="step"
        type="range"
        min="0"
        :max="STEPS"
        :disabled="all"
        aria-label="How many messages to keep"
        class="min-w-0 flex-1 accent-[var(--btn)] disabled:opacity-40"
      />
      <input
        :value="model ?? ''"
        type="number"
        min="1"
        step="1"
        inputmode="numeric"
        :disabled="all"
        aria-label="Number of messages to keep"
        :class="[field.input, 'w-28 text-right disabled:opacity-40']"
        data-testid="keep-count-number"
        @change="typed"
      />
    </div>
    <label class="mt-1 flex items-center gap-2 text-px-13.5">
      <input v-model="all" type="checkbox" :class="check" data-testid="keep-all" /> All
      <span class="text-muted">
        {{ capBytes !== null ? `(up to your ${size(capBytes)})` : '' }}
      </span>
    </label>
    <p :class="field.hint">
      The newest messages, across all its folders. They come in newest first, in batches, so recent
      mail shows up soon.
      <template v-if="estimate !== null">
        About {{ size(estimate) }} at this mail's usual size.
        <span v-if="overCap" class="text-danger">
          More than your {{ size(capBytes!) }}: syncing stops there.</span
        >
      </template>
    </p>
  </div>
</template>
