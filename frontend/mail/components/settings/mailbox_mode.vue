<script setup lang="ts">
/**
 * The one choice about a mailbox: Private, where its owner's devices fetch and
 * send, and the server only has copies it can't read; or Always on, where
 * the server does it too (lib/mailbox_modes.ts says what each means).
 */
import { MODES, type MailboxMode } from '~/mail/lib/mailbox_modes'

defineProps<{ modelValue: MailboxMode }>()
const emit = defineEmits<{ 'update:modelValue': [mode: MailboxMode] }>()
</script>

<template>
  <fieldset class="flex flex-col gap-2" data-testid="mailbox-mode">
    <legend class="sr-only">How this mailbox works</legend>
    <label
      v-for="(mode, key) in MODES"
      :key="key"
      :class="[
        'flex cursor-pointer gap-3 rounded-lg border px-4 py-3',
        modelValue === key ? 'border-[var(--btn)] bg-paper' : 'border-line hover:bg-paper',
      ]"
    >
      <input
        type="radio"
        name="mailbox-mode"
        :value="key"
        :checked="modelValue === key"
        class="mt-0.5 size-4 shrink-0 accent-[var(--btn)]"
        :data-testid="`mode-${key}`"
        @change="emit('update:modelValue', key)"
      />
      <span class="flex-1">
        <span class="flex items-center gap-1.5 text-sm font-medium">
          <component :is="mode.icon" :size="14" /> {{ mode.name }}
        </span>
        <span class="mt-0.5 block text-px-12.5 text-muted">{{ mode.what }}</span>
        <span class="mt-1 block text-px-12.5 text-muted">{{ mode.cost }}</span>
      </span>
    </label>
  </fieldset>
</template>
