<script setup lang="ts">
/**
 * What this chat's notifications show on this iPhone. The choice stays on
 * the phone: nobody else, not even the people in the chat, can tell.
 */
import { Eye } from '@lucide/vue'
import { Link } from '~/components/navigation'
import type { Preview, PreviewChoice } from '@shared/chat/client'
import { button, field, link } from '~/styles'

const props = defineProps<{
  choice: PreviewChoice
  defaults: Preview
  busy?: boolean
}>()
const emit = defineEmits<{ save: [choice: PreviewChoice]; close: [] }>()

type Part = keyof Preview
const PARTS: { part: Part; label: string }[] = [
  { part: 'name', label: "Sender's name" },
  { part: 'text', label: 'Message' },
]

const valueOf = (part: Part) => {
  const value = props.choice[part]
  return value === undefined ? '' : value ? 'show' : 'hide'
}

function change(part: Part, value: string) {
  const next: PreviewChoice = { ...props.choice }
  if (value === '') delete next[part]
  else next[part] = value === 'show'
  emit('save', next)
}
</script>

<template>
  <div
    class="absolute top-14 right-3 z-30 w-[340px] max-w-[calc(100vw-24px)] rounded-card border border-line-2 bg-card p-5 shadow-xl"
    role="dialog"
    aria-label="Notification previews"
    data-testid="preview-panel"
    @keydown.esc="emit('close')"
  >
    <h3 class="flex items-center gap-2 text-[15px] font-semibold">
      <Eye :size="16" /> Notification previews
    </h3>
    <p class="mt-1.5 text-[13px] text-pretty text-muted">
      What notifications from this chat show on this iPhone. They're decrypted on the iPhone: Apple
      and our server never see them.
    </p>
    <div v-for="{ part, label } in PARTS" :key="part" :class="['mt-4', field.wrapper]">
      <label :class="field.label" :for="`preview-${part}`">{{ label }}</label>
      <select
        :id="`preview-${part}`"
        :class="field.input"
        :value="valueOf(part)"
        :disabled="busy"
        :data-testid="`preview-${part}`"
        @change="change(part, ($event.target as HTMLSelectElement).value)"
      >
        <option value="">As in Settings ({{ defaults[part] ? 'show' : 'hide' }})</option>
        <option value="show">Show</option>
        <option value="hide">Hide</option>
      </select>
    </div>
    <div class="mt-4 flex items-center justify-between gap-2">
      <button type="button" :class="button({ size: 'sm' })" @click="emit('close')">Done</button>
      <Link route="messages.show" :class="[link, 'text-[13px]']">Change for all chats</Link>
    </div>
  </div>
</template>
