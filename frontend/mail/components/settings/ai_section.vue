<script setup lang="ts">
/**
 * Settings → Local AI: Qwen models for rules that ask a yes-or-no question
 * about new mail. For Always on mailboxes they run on the Chatter server, for
 * Private ones in the desktop app (lib/ai_here.ts).
 */
import { computed } from 'vue'
import AiModels from '~/mail/components/settings/ai_models.vue'
import { aiHere, aiOnServer, privateMailboxes } from '~/mail/lib/ai_here'

const unavailable = computed(() => !aiHere.value && !aiOnServer.value && !privateMailboxes.value)
const both = computed(() => aiOnServer.value && (aiHere.value || privateMailboxes.value))

const section = 'rounded-card border border-line bg-card p-6'
</script>

<template>
  <section :class="section" data-testid="ai-section">
    <h2 class="font-semibold">Local AI</h2>
    <p class="mt-1 text-px-13.5 text-muted">
      A small AI model that reads new mail for your rules and answers a yes-or-no question, like “Is
      this a newsletter?” Your mail is never sent to an AI company.
    </p>
    <p v-if="unavailable" class="mt-4 text-px-13.5" data-testid="ai-unavailable">
      Local AI isn’t available here. Your rules still sort mail by sender, subject, words and files.
      Only the AI question is missing.
    </p>

    <div v-if="aiHere" class="mt-5" data-testid="ai-here">
      <h3 class="text-px-13.5 font-medium">On this computer</h3>
      <p class="mt-1 text-px-13.5 text-muted">
        For mail that only your devices can read. Mail that came while Chatter was closed is sorted
        when you open it here.
      </p>
      <AiModels home="here" />
    </div>
    <div v-else-if="privateMailboxes" class="mt-5" data-testid="ai-elsewhere">
      <h3 class="text-px-13.5 font-medium">Private mailboxes</h3>
      <p class="mt-1 text-px-13.5 text-muted">
        Only Chatter on your computer can ask AI about them. Add a model there, in Settings → Email
        → Local AI. New mail is sorted when Chatter is open on that computer.
      </p>
    </div>

    <div v-if="aiOnServer" class="mt-5" data-testid="ai-on-server">
      <template v-if="both">
        <h3 class="text-px-13.5 font-medium">Always on mailboxes</h3>
        <p class="mt-1 text-px-13.5 text-muted">The model runs on the Chatter server.</p>
      </template>
      <p v-else class="text-px-13.5 text-muted">It runs on the Chatter server.</p>
      <AiModels home="server" />
    </div>
  </section>
</template>
