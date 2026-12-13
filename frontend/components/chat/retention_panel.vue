<script setup lang="ts">
/** How long your messages in one chat last. Everyone else chooses for theirs. */
import { Timer } from '@lucide/vue'
import { Link } from '~/components/navigation'
import type { Retention } from '@shared/chat/protocol'
import RetentionSelect from '~/components/chat/retention_select.vue'
import { retentionLabel } from '~/lib/chat'
import { button, field, link } from '~/styles'

defineProps<{
  /** Undefined follows the default. */
  retention: Retention | undefined
  defaultRetention: Retention
  busy?: boolean
}>()
const emit = defineEmits<{ save: [retention: Retention | undefined]; close: [] }>()
</script>

<template>
  <div
    class="absolute top-14 right-3 z-30 w-[340px] max-w-[calc(100vw-24px)] rounded-card border border-line-2 bg-card p-5 shadow-xl"
    role="dialog"
    aria-label="Disappearing messages"
    data-testid="retention-panel"
    @keydown.esc="emit('close')"
  >
    <h3 class="flex items-center gap-2 text-[15px] font-semibold">
      <Timer :size="16" /> Disappearing messages
    </h3>
    <p class="mt-1.5 text-[13px] text-pretty text-muted">
      New messages you send here are deleted for everyone this long after you send them, even if
      they haven't been read. Messages you already sent don't change.
    </p>
    <div :class="['mt-4', field.wrapper]">
      <label :class="field.label" for="chatRetention">Delete my messages after</label>
      <RetentionSelect
        id="chatRetention"
        name="chatRetention"
        :class="field.input"
        :model-value="retention"
        :fallback="`My default (${retentionLabel(defaultRetention)})`"
        :disabled="busy"
        @update:model-value="emit('save', $event)"
      />
    </div>
    <div class="mt-4 flex items-center justify-between gap-2">
      <button type="button" :class="button({ size: 'sm' })" @click="emit('close')">Done</button>
      <Link route="messages.show" :class="[link, 'text-[13px]']">Change my default</Link>
    </div>
  </div>
</template>
