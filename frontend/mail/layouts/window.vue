<script setup lang="ts">
/**
 * A message in a window of its own (reading, writing or editing): the page
 * fills the window, with no header, folders or list. See lib/windows.ts.
 */
import { useRoute } from 'vue-router'
import FlashToasts from '~/components/flash_toasts.vue'
import MailGate from '~/mail/components/mail_gate.vue'
import AskDialog from '~/mail/components/ask_dialog.vue'
import { mailLock } from '~/mail/lib/encryption_state'
import { paneKey } from '~/mail/lib/pane_key'

const route = useRoute()
</script>

<template>
  <div
    class="flex h-dvh flex-col bg-paper pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
    data-testid="separate-window"
  >
    <MailGate v-if="mailLock === 'locked' || mailLock === 'changed'" />
    <RouterView v-else :key="paneKey(route)" />
    <AskDialog />
    <FlashToasts />
  </div>
</template>
