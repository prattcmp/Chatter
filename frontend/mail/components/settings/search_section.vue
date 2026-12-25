<script setup lang="ts">
/**
 * The phone and desktop apps: the searchable copy of mail kept on this device (lib/local_search.ts). How
 * much of it there is, when it was last brought up to date, and turning it
 * off or starting it again.
 */
import { computed, onMounted } from 'vue'
import { toast } from 'vue-sonner'
import {
  localSearch,
  rebuildLocalSearch,
  setLocalSearch,
  syncLocalSearch,
} from '~/mail/lib/local_search'
import { device } from '~/mail/lib/platform'
import { button } from '~/styles'

onMounted(() => void syncLocalSearch())

const status = computed(() => {
  if (!localSearch.enabled) return 'Search asks the server.'
  const state = localSearch.state
  if (!state) return 'Getting ready…'
  const count = state.count.toLocaleString()
  const messages = `${count} message${state.count === 1 ? '' : 's'}`
  if (!state.complete) {
    return localSearch.syncing
      ? `Copying your mail to this ${device}: ${messages} so far. Until it's done, search asks your server.`
      : `${messages} copied so far. The rest comes the next time Chatter checks for mail.`
  }
  const when = state.syncedAt
    ? new Date(state.syncedAt).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : null
  return `${messages} ready to search on this ${device}${when ? `, up to date as of ${when}` : ''}.`
})

async function toggle(on: boolean) {
  try {
    await setLocalSearch(on)
  } catch (error) {
    toast.error((error as Error).message)
  }
}

async function rebuild() {
  try {
    await rebuildLocalSearch()
    toast.success('Search copy rebuilt.')
  } catch (error) {
    toast.error((error as Error).message)
  }
}

const section = 'rounded-card border border-line bg-card p-6'
const check = 'size-4 accent-[var(--btn)]'
</script>

<template>
  <section :class="section" data-testid="search-setting">
    <h2 class="font-semibold">Search on this {{ device }}</h2>
    <p class="mt-1 text-px-13.5 text-muted">
      Chatter keeps a searchable copy of your mail here (who it's from and to, the subject and the
      text), so search answers as you type, even with no connection. Opening a message still gets it
      from your server.
    </p>
    <label class="mt-4 flex items-center gap-2 text-px-13.5">
      <input
        type="checkbox"
        :checked="localSearch.enabled"
        :class="check"
        data-testid="setting-local-search"
        @change="toggle(($event.target as HTMLInputElement).checked)"
      />
      Search on this {{ device }}
    </label>
    <p class="mt-3 text-px-12.5 text-muted" data-testid="local-search-status">{{ status }}</p>
    <p v-if="localSearch.error" class="mt-1 text-px-12.5 text-danger">{{ localSearch.error }}</p>
    <button
      v-if="localSearch.enabled"
      type="button"
      :class="['mt-4', button({ variant: 'secondary', size: 'sm' })]"
      :disabled="localSearch.syncing"
      data-testid="local-search-rebuild"
      @click="rebuild"
    >
      Rebuild
    </button>
  </section>
</template>
