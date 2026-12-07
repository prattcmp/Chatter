<script setup lang="ts">
/** /chats: a new draft, or with #<id> an open chat. One page for all of them. */
import AppLayout from '~/layouts/app.vue'
import ChatLayout from '~/layouts/chat.vue'
import Conversation from '~/components/chat/conversation.vue'
import { useChat } from '~/composables/use_chat'
import { type ChatPageProps, openChatId, pendingDraft, syncOpenChat } from '~/lib/chat'
import { computed } from 'vue'

defineOptions({ layout: [AppLayout, ChatLayout] })
defineProps<ChatPageProps>()

syncOpenChat()
const { list } = useChat()
/** Only once it's loaded: a chat started on another browser may still be syncing. */
const chatId = computed(() =>
  list.value.some((c) => c.record.chatId === openChatId.value) ? openChatId.value : null
)
</script>

<template>
  <Conversation
    :key="chatId ?? `draft:${pendingDraft?.chips.map((c) => c.token).join() ?? ''}`"
    :chat-id="chatId"
    :phone-country="phoneCountry"
  />
</template>
