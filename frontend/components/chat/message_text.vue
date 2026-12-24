<script setup lang="ts">
/**
 * A message's text with its web links clickable. Built from text nodes and
 * anchors, never HTML, so nothing in a message can run or restyle the page.
 * Links open outside Chatter (in the iOS app, in Safari) and don't tell the
 * site where they were clicked. Every href is checked again here, so only
 * an http(s) address ever reaches the page; anything else shows as text.
 */
import { computed } from 'vue'
import { linkify } from '@shared/chat/links'
import { safeHref } from '@shared/safe_url'

const props = defineProps<{ body: string }>()
const parts = computed(() => linkify(props.body))
</script>

<template>
  <template v-for="(part, i) in parts" :key="i">
    <a
      v-if="'href' in part && safeHref(part.href)"
      :href="safeHref(part.href)"
      target="_blank"
      rel="noopener noreferrer nofollow"
      referrerpolicy="no-referrer"
      class="underline decoration-current/50 underline-offset-2 [overflow-wrap:anywhere] hover:decoration-current focus-visible:rounded-sm focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:outline-none"
      data-testid="message-link"
      >{{ part.text }}</a
    >
    <template v-else>{{ part.text }}</template>
  </template>
</template>
