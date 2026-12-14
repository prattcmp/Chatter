<script setup lang="ts">
/**
 * Safety numbers for the people who joined this chat. Compare them in
 * person or over a call: if they match, nobody (including the server) is in
 * the middle. When both of you write under your account names, the number
 * is the same in every chat between you, so one comparison (marked as
 * verified) covers them all. Under a chat name it's only for this chat, so
 * it can't link two chats.
 */
import { onMounted, ref } from 'vue'
import { ShieldCheck } from '@lucide/vue'
import type { ChatClient } from '@shared/chat/client'
import { formatSafetyNumber } from '@shared/e2ee/safety_number'
import { useChat } from '~/composables/use_chat'
import type { Person } from '~/lib/chat'
import { button } from '~/styles'

const props = defineProps<{ chatId: string; people: Person[] }>()
const emit = defineEmits<{ close: [] }>()

const { run } = useChat()
type Row = Awaited<ReturnType<ChatClient['safetyNumbers']>>[number]
const rows = ref<Row[]>([])
const loading = ref(true)
const saving = ref(false)

const labelOf = (memberId: string) =>
  props.people.find((p) => p.memberId === memberId)?.name ?? 'Someone'
const pending = () => props.people.filter((p) => !p.joined).length

const load = async () => {
  rows.value = await run((client) => client.safetyNumbers(props.chatId))
}

onMounted(async () => {
  await load()
  loading.value = false
})

async function markVerified(row: Row) {
  saving.value = true
  try {
    await run((client) => client.markVerified(props.chatId, row.memberId, !row.verified))
    await load()
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div
    class="absolute top-14 right-3 z-30 w-[340px] max-w-[calc(100vw-24px)] rounded-card border border-line-2 bg-card p-5 shadow-xl"
    role="dialog"
    aria-label="Verify safety numbers"
  >
    <h3 class="flex items-center gap-2 text-[15px] font-semibold">
      <ShieldCheck :size="16" /> Verify encryption
    </h3>
    <p class="mt-1.5 text-[13px] text-pretty text-muted">
      Compare these numbers with each person (in person or on a call). If they match, your messages
      can only be read by them.
    </p>

    <p v-if="loading" class="mt-4 text-[13px] text-muted">Loading…</p>
    <ul v-else class="mt-4 flex flex-col gap-4">
      <li v-for="row in rows" :key="row.memberId">
        <div class="text-[13px] font-medium">{{ labelOf(row.memberId) }}</div>
        <div class="mt-1.5 grid grid-cols-4 gap-x-3 gap-y-1 font-mono text-[13px] text-ink-2">
          <span v-for="(group, i) in formatSafetyNumber(row.number)" :key="i">{{ group }}</span>
        </div>
        <p v-if="row.warning" class="mt-1.5 text-[12.5px] text-pretty text-danger">
          Their keys aren't the ones you had before. Compare before you trust them.
        </p>
        <p v-if="row.scope === 'account'" class="mt-1.5 text-[12.5px] text-pretty text-subtle">
          The same number in every chat with them.
          <template v-if="row.verified">You verified it.</template>
        </p>
        <p v-else class="mt-1.5 text-[12.5px] text-pretty text-subtle">
          Only for this chat, because one of you uses a chat name here.
        </p>
        <button
          v-if="row.scope === 'account'"
          type="button"
          :class="['mt-2', button({ variant: 'ghost', size: 'sm' })]"
          :disabled="saving"
          data-testid="mark-verified"
          @click="markVerified(row)"
        >
          {{ row.verified ? 'Unmark as verified' : 'Mark as verified' }}
        </button>
      </li>
      <li v-if="!rows.length" class="text-[13px] text-muted">Nobody to verify yet.</li>
    </ul>
    <p v-if="!loading && pending()" class="mt-4 text-[12.5px] text-pretty text-subtle">
      People who haven't replied yet can be verified once they do.
    </p>
    <button
      type="button"
      :class="['mt-5', button({ variant: 'ghost', size: 'sm' })]"
      @click="emit('close')"
    >
      Close
    </button>
  </div>
</template>
