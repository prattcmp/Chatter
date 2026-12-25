<script setup lang="ts">
/** A quiet note in the header when changes are waiting for a connection. */
import { computed } from 'vue'
import { CloudOff, RefreshCw } from '@lucide/vue'
import { pendingChanges, store, sync } from '~/calendar/lib/store'

const label = computed(() => {
  if (store.status !== 'offline') return ''
  const n = pendingChanges.value
  return n ? `Offline · ${n} change${n === 1 ? '' : 's'} waiting` : 'Offline'
})
</script>

<template>
  <button
    v-if="label"
    type="button"
    class="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-ui px-2 text-px-12.5 text-muted hover:text-ink"
    :title="'Try syncing now'"
    data-testid="sync-status"
    @click="sync()"
  >
    <CloudOff :size="14" />
    <span class="max-[520px]:sr-only">{{ label }}</span>
  </button>
  <span
    v-else-if="store.status === 'syncing'"
    class="inline-flex size-8 items-center justify-center text-subtle"
    aria-label="Syncing"
  >
    <RefreshCw :size="14" class="animate-spin [animation-duration:1.6s]" />
  </span>
</template>
