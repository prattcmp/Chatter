<script setup lang="ts">
/** A labeled input with its hint or error, in the shared field style. */
import { useId } from 'vue'
import { field } from '~/styles'

const model = defineModel<string | number | null>()
defineProps<{
  label: string
  name: string
  type?: string
  hint?: string
  error?: string
  autocomplete?: string
  placeholder?: string
  required?: boolean
}>()
const id = useId()
</script>

<template>
  <div :class="field.wrapper">
    <label :for="id" :class="field.label">{{ label }}</label>
    <input
      :id="id"
      v-model="model"
      :name="name"
      :type="type ?? 'text'"
      :autocomplete="autocomplete"
      :placeholder="placeholder"
      :required="required"
      :aria-invalid="error ? 'true' : undefined"
      :aria-describedby="error || hint ? `${id}-note` : undefined"
      :class="field.input"
    />
    <p v-if="error" :id="`${id}-note`" :class="field.error">{{ error }}</p>
    <p v-else-if="hint" :id="`${id}-note`" :class="field.hint">{{ hint }}</p>
  </div>
</template>
