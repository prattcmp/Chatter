<script setup lang="ts">
/**
 * Your name in one chat: your account name, or any other. A new chat under
 * another name is always separate, so people can't tell it's you.
 */
import { onMounted, ref } from 'vue'
import { UserPen } from '@lucide/vue'
import { MAX_NAME_LENGTH, cleanName } from '@shared/chat/protocol'
import { button, field } from '~/styles'

const props = defineProps<{
  /** The name in use, or null for the account name. */
  name: string | null
  accountName: string
  /** A chat that hasn't started yet. */
  draft: boolean
  busy?: boolean
  error?: string | null
}>()
const emit = defineEmits<{ save: [name: string | null]; separate: []; close: [] }>()

const text = ref(props.name ?? '')
const input = ref<HTMLInputElement | null>(null)
onMounted(() => input.value?.focus())

function save() {
  const name = cleanName(text.value)
  if (name) emit('save', name)
}
</script>

<template>
  <form
    class="absolute top-14 right-3 z-30 w-[340px] max-w-[calc(100vw-24px)] rounded-card border border-line-2 bg-card p-5 shadow-xl"
    role="dialog"
    aria-label="Your name in this chat"
    data-testid="name-panel"
    @submit.prevent="save"
    @keydown.esc="emit('close')"
  >
    <h3 class="flex items-center gap-2 text-[15px] font-semibold">
      <UserPen :size="16" /> Your name in this chat
    </h3>
    <p class="mt-1.5 text-[13px] text-pretty text-muted">
      <template v-if="draft">
        With a different name, this starts as a separate chat that doesn't show your account name.
      </template>
      <template v-else>
        People here will see the new name from now on, also on older messages. They may remember the
        old one.
      </template>
    </p>
    <div :class="['mt-4', field.wrapper]">
      <label :class="field.label" for="chatName">Name</label>
      <input
        id="chatName"
        ref="input"
        v-model="text"
        name="chatName"
        type="text"
        autocomplete="off"
        :maxlength="MAX_NAME_LENGTH"
        :placeholder="accountName"
        :class="field.input"
      />
      <span v-if="error" :class="field.error" role="alert">{{ error }}</span>
    </div>
    <div class="mt-4 flex flex-wrap gap-2">
      <button type="submit" :class="button({ size: 'sm' })" :disabled="busy || !cleanName(text)">
        Save
      </button>
      <button
        type="button"
        :class="button({ variant: 'ghost', size: 'sm' })"
        @click="emit('close')"
      >
        Cancel
      </button>
    </div>
    <div v-if="name !== null" class="mt-4 border-t border-line pt-4">
      <button
        type="button"
        :class="button({ variant: 'secondary', size: 'sm' })"
        :disabled="busy"
        data-testid="use-account-name"
        @click="emit('save', null)"
      >
        Use my account name
      </button>
      <p v-if="!draft" class="mt-1.5 text-[12.5px] text-pretty text-muted">
        Shows “{{ accountName }}” to everyone in this chat.
      </p>
    </div>
    <div v-if="!draft" class="mt-4 border-t border-line pt-4">
      <button
        type="button"
        :class="button({ variant: 'secondary', size: 'sm' })"
        data-testid="separate-chat"
        @click="emit('separate')"
      >
        Start a separate chat
      </button>
      <p class="mt-1.5 text-[12.5px] text-pretty text-muted">
        With the same people, under another name. This chat stays as it is.
      </p>
    </div>
  </form>
</template>
