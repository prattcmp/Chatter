<script setup lang="ts">
import { Mail } from '@lucide/vue'
import { canOpenWindows } from '~/mail/lib/platform'
</script>

<template>
  <div class="grid flex-1 place-items-center p-6 text-center">
    <div class="max-w-[320px] text-px-13.5 text-pretty text-muted">
      <Mail :size="28" class="mx-auto mb-3 text-subtle" />
      Choose a message to read it here.
      <template v-if="canOpenWindows()"> Double-click one to open it in its own window.</template>
    </div>
  </div>
</template>
