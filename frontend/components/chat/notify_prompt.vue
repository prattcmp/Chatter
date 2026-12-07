<script setup lang="ts">
/**
 * In the iOS app: asks, once per chat, whether to notify this phone about
 * replies. It has to be a choice: it tells the server whose chat this is.
 */
import { Bell } from '@lucide/vue'
import { button } from '~/styles'

defineProps<{ busy: boolean }>()
const emit = defineEmits<{ choose: [on: boolean] }>()
</script>

<template>
  <div
    class="flex shrink-0 gap-3 border-t border-line bg-card px-4 py-3"
    role="group"
    aria-label="Notifications"
    data-testid="notify-prompt"
  >
    <Bell :size="16" class="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
    <div class="min-w-0 flex-1">
      <p class="text-sm font-medium">Get notified about replies?</p>
      <p class="mt-0.5 text-[12.5px] text-pretty text-muted">
        Our server would then know this chat is yours, and who you're talking to if they turn it on
        too. It still can't read your messages.
      </p>
      <div class="mt-2.5 flex gap-2">
        <button
          type="button"
          :class="button({ size: 'sm' })"
          :disabled="busy"
          data-testid="notify-on"
          @click="emit('choose', true)"
        >
          Turn on
        </button>
        <button
          type="button"
          :class="button({ variant: 'ghost', size: 'sm' })"
          :disabled="busy"
          data-testid="notify-off"
          @click="emit('choose', false)"
        >
          Not now
        </button>
      </div>
    </div>
  </div>
</template>
