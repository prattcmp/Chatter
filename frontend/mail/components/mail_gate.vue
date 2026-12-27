<script setup lang="ts">
/**
 * In place of mail this device can't open: the same unlock as chats have
 * (they share their keys), or, if encryption was reset since, fetching the
 * mail again.
 */
import { onMounted, ref } from 'vue'
import { toast } from 'vue-sonner'
import E2eeGate from '~/components/chat/e2ee_gate.vue'
import { mailLock } from '~/mail/lib/encryption_state'
import { refresh } from '~/mail/lib/mailbox_store'
import { openKeysHere, turnOnEncryption } from '~/mail/lib/sealed'
import { button } from '~/styles'

const busy = ref(false)

onMounted(() => void openKeysHere())

async function fetchAgain() {
  busy.value = true
  try {
    await turnOnEncryption({ replace: true })
    toast.success('Your mail is being fetched again.')
    await refresh()
  } catch (error) {
    toast.error((error as Error).message)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div
    v-if="mailLock === 'changed'"
    class="grid flex-1 place-items-center p-6"
    data-testid="mail-keys-changed"
  >
    <div class="max-w-[420px] text-center">
      <h2 class="text-px-17 font-semibold">Your encryption keys were reset</h2>
      <p class="mt-2 text-sm text-pretty text-muted">
        The mail stored on the server was encrypted with the old ones, so nobody can open it any
        more. Chatter can fetch it again from your mail accounts. Drafts, labels and anything that
        was only in Chatter are lost.
      </p>
      <button
        type="button"
        :class="['mt-4', button({ size: 'sm' })]"
        :disabled="busy"
        data-testid="mail-fetch-again"
        @click="fetchAgain"
      >
        {{ busy ? 'Starting…' : 'Fetch my mail again' }}
      </button>
    </div>
  </div>
  <E2eeGate v-else class="flex-1" data-testid="mail-locked" @retry="openKeysHere" />
</template>
