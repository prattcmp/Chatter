<script setup lang="ts">
/**
 * A chat someone started with us, under "Ask me first": who it's from, and
 * nothing of what they wrote until it's accepted. Either choice stays
 * between our own browsers: the sender can't tell a declined request from
 * one that hasn't been read.
 */
import { MailQuestionMark } from '@lucide/vue'
import { Link } from '~/components/navigation'
import { button, link } from '~/styles'

defineProps<{ from: string; others: number; busy: boolean; keysChanged?: boolean }>()
const emit = defineEmits<{ accept: []; decline: [] }>()
</script>

<template>
  <div class="grid flex-1 place-items-center p-6" data-testid="request-panel">
    <div class="flex max-w-[380px] flex-col items-center gap-3 text-center">
      <MailQuestionMark :size="28" class="text-muted" aria-hidden="true" />
      <p class="text-[15px] font-semibold text-pretty">
        {{ from }} wants to chat with you<template v-if="others">
          and {{ others }} other{{ others === 1 ? '' : 's' }}</template
        >
      </p>
      <p class="text-sm text-pretty text-muted">
        You'll see their messages if you accept. If you decline, the chat is deleted and they aren't
        told. The name is the one they chose, so it may not be who they say.
      </p>
      <p v-if="keysChanged" class="text-sm text-pretty text-danger" role="alert">
        Its address belonged to a different account in your other chats. It may not be who you
        think.
      </p>
      <div class="mt-1 flex gap-2">
        <button
          type="button"
          :class="button({ size: 'sm' })"
          :disabled="busy"
          data-testid="request-accept"
          @click="emit('accept')"
        >
          Accept
        </button>
        <button
          type="button"
          :class="button({ variant: 'ghost', size: 'sm' })"
          :disabled="busy"
          data-testid="request-decline"
          @click="emit('decline')"
        >
          Decline
        </button>
      </div>
      <Link route="messages.show" :class="[link, 'text-[12.5px]']">Message request settings</Link>
    </div>
  </div>
</template>
