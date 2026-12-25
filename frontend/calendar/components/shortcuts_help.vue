<script setup lang="ts">
import Modal from '~/calendar/components/modal.vue'

defineEmits<{ close: [] }>()
const keys: [string[], string][] = [
  [['t'], 'Go to today'],
  [['←', '→'], 'Previous and next (also k and j)'],
  [['y'], 'Year'],
  [['m'], 'Month'],
  [['w'], 'Week'],
  [['x'], '3 days'],
  [['d'], 'Day'],
  [['a'], 'Agenda'],
  [['n'], 'New event (also c)'],
  [['q'], 'Quick add'],
  [['/'], 'Search'],
  [['?'], 'These shortcuts'],
  [['Esc'], 'Close'],
]
</script>

<template>
  <Modal title="Keyboard shortcuts" width="380px" @close="$emit('close')">
    <dl class="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2.5 p-5 text-sm">
      <template v-for="[combo, label] in keys" :key="label">
        <dt class="flex gap-1">
          <kbd
            v-for="k in combo"
            :key="k"
            class="inline-grid h-6 min-w-6 place-items-center rounded-[5px] border border-line-2 px-1.5 font-mono text-px-12 text-ink-2"
            >{{ k }}</kbd
          >
        </dt>
        <dd class="text-ink-2">{{ label }}</dd>
      </template>
    </dl>
  </Modal>
</template>
