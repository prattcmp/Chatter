<script setup lang="ts">
/** How long messages last. With `fallback`, the first choice leaves it unset. */
import { computed } from 'vue'
import { RETENTION_SECONDS, type Retention } from '@shared/chat/protocol'
import { retentionLabel } from '~/lib/chat'

const props = defineProps<{
  modelValue: Retention | undefined
  fallback?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [value: Retention | undefined] }>()

const selected = computed(() => {
  if (props.modelValue === undefined) return 'default'
  return props.modelValue === null ? 'off' : String(props.modelValue)
})

function choose(event: Event) {
  const { value } = event.target as HTMLSelectElement
  emit('update:modelValue', value === 'default' ? undefined : value === 'off' ? null : +value)
}
</script>

<template>
  <select :value="selected" @change="choose">
    <option v-if="fallback" value="default">{{ fallback }}</option>
    <option value="off">{{ retentionLabel(null) }}</option>
    <option v-for="seconds in RETENTION_SECONDS" :key="seconds" :value="String(seconds)">
      {{ retentionLabel(seconds) }}
    </option>
  </select>
</template>
