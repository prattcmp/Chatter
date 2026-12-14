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
    class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-card px-4 py-2.5"
    role="alert"
    data-testid="key-warning"
  >
    <ShieldAlert :size="16" class="shrink-0 text-danger" aria-hidden="true" />
    <p class="min-w-0 flex-1 text-[13px] text-pretty">
      <template v-if="person.keyWarning?.kind === 'unconfirmed'"
        >This chat says it's from {{ person.name }}, but their account didn't vouch for
        it.</template
      >
      <template v-else
        >{{ person.name }}'s encryption keys aren't the ones you had before.</template
      >
      Someone else could be reading. Compare safety numbers with them in person or on a call before
      you go on.
    </p>
    <div class="flex gap-2">
      <button
        type="button"
        :class="button({ variant: 'ghost', size: 'sm' })"
        @click="emit('verify')"
      >
        Compare numbers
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
