<script setup lang="ts">
/** "Save password on this iPhone", under a password field. iOS app only. */
const checked = defineModel<boolean>({ required: true })
</script>

<template>
  <label class="flex items-center gap-2.5 text-sm text-ink-2">
    <input
      v-model="checked"
      type="checkbox"
      name="savePassword"
      class="size-4 accent-[var(--brand)]"
    />
    Save password on this iPhone
  </label>
</template>
