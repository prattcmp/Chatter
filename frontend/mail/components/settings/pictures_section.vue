<script setup lang="ts">
/**
 * Pictures from elsewhere: mail doesn't load them unless asked (they tell
 * the sender when a message is read). These are the senders whose
 * pictures are always shown, added from a message's "Always from this
 * sender".
 */
import { onMounted, ref } from 'vue'
import { toast } from 'vue-sonner'
import { X } from '@lucide/vue'
import { trustedSenders } from '~/mail/lib/mail'

const senders = ref<string[] | null>(null)

onMounted(async () => {
  try {
    senders.value = await trustedSenders.list()
  } catch {
    senders.value = []
  }
})

async function remove(address: string) {
  try {
    await trustedSenders.remove(address)
    senders.value = (senders.value ?? []).filter((a) => a !== address)
  } catch (error) {
    toast.error((error as Error).message)
  }
}

const section = 'rounded-card border border-line bg-card p-6'
</script>

<template>
  <section :class="section" data-testid="pictures-setting">
    <h2 class="font-semibold">Pictures from elsewhere</h2>
    <p class="mt-1 text-px-13.5 text-muted">
      Chatter doesn't load pictures from elsewhere until you ask, since they can tell the sender
      when you read a message. When you do, your Chatter server fetches them, so senders don't see
      where you are.
    </p>
    <p v-if="senders && !senders.length" class="mt-3 text-px-13.5 text-muted">
      Choose “Always from this sender” on a message to always show that sender's pictures.
    </p>
    <ul v-else-if="senders" class="mt-3 flex flex-wrap gap-2">
      <li
        v-for="address in senders"
        :key="address"
        class="flex items-center gap-1 rounded-full border border-line-2 bg-paper py-0.5 pr-1 pl-3 text-px-13"
      >
        {{ address }}
        <button
          type="button"
          class="grid size-6 cursor-pointer place-items-center rounded-full text-muted hover:text-ink"
          :aria-label="`Stop showing pictures from ${address}`"
          @click="remove(address)"
        >
          <X :size="12" />
        </button>
      </li>
    </ul>
  </section>
</template>
