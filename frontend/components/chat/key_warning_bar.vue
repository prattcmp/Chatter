<script setup lang="ts">
/**
 * People whose keys don't match the account we know them by (M-A): the
 * server, or whoever runs it, may be in the middle. An invitation to them
 * is held until we say these keys are fine.
 */
import { ShieldAlert } from '@lucide/vue'
import type { Person } from '~/lib/chat'
import { button } from '~/styles'

defineProps<{ people: Person[]; busy: boolean }>()
const emit = defineEmits<{ verify: []; accept: [memberId: string] }>()
</script>

<template>
  <div
    v-for="person in people"
    :key="person.memberId"
    class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-card px-4 py-2.5"
    role="alert"
    data-testid="key-warning"
  >
    <!-- Where the text and the buttons don't both fit, the buttons go below it. -->
    <div class="flex min-w-0 flex-[1_1_20rem] items-start gap-3">
      <ShieldAlert :size="16" class="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
      <p class="min-w-0 flex-1 text-px-13 text-pretty break-words">
        <template v-if="person.keyWarning?.kind === 'unconfirmed'"
          >This chat says it's from {{ person.name }}, but their account didn't vouch for
          it.</template
        >
        <template v-else>{{ person.name }}'s encryption keys have changed.</template>
        You may be talking to someone else. Compare
        <strong class="font-bold">Safety Numbers</strong> with them to confirm their identity.
      </p>
    </div>
    <div class="ml-4 flex flex-wrap gap-x-2">
      <button
        type="button"
        :class="button({ variant: 'ghost', size: 'sm' })"
        data-testid="key-warning-compare"
        @click="emit('verify')"
      >
        Compare Safety Numbers
      </button>
      <button
        type="button"
        :class="button({ variant: 'ghost', size: 'sm' })"
        :disabled="busy"
        data-testid="key-warning-accept"
        @click="emit('accept', person.memberId)"
      >
        Trust these keys
      </button>
    </div>
  </div>
</template>
