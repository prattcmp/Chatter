<script setup lang="ts">
/**
 * Unlocks (or sets up) this device's keys, the same ones chats have. Then,
 * unless a Private mailbox is all they're for, turns on encryption for mail
 * stored on the server.
 */
import { onMounted, ref, watch } from 'vue'
import E2eeGate from '~/components/chat/e2ee_gate.vue'
import { useE2ee } from '~/composables/use_e2ee'
import { openKeysHere, turnOnEncryption } from '~/mail/lib/sealed'
import { button, field } from '~/styles'

const props = defineProps<{ keysOnly?: boolean }>()
const emit = defineEmits<{ done: []; cancel: [] }>()

const { status, offerPasskey } = useE2ee()
const error = ref('')

async function turnOn() {
  error.value = ''
  try {
    if (!props.keysOnly) await turnOnEncryption()
    emit('done')
  } catch (err) {
    error.value = (err as Error).message
  }
}

const ready = () => status.value === 'ready' && !offerPasskey.value
watch([status, offerPasskey], () => ready() && void turnOn())
onMounted(async () => {
  await openKeysHere()
  if (ready()) await turnOn()
})
</script>

<template>
  <div data-testid="encrypt-first">
    <p v-if="error" :class="[field.hint, 'text-danger']" role="alert">{{ error }}</p>
    <template v-else-if="status !== 'ready' || offerPasskey">
      <p class="text-px-13.5 text-muted">
        Your mail is locked with the same keys as your chats, so this device needs them first.
      </p>
      <E2eeGate class="mt-4" @retry="openKeysHere" />
    </template>
    <p v-else class="text-px-13.5 text-muted">
      {{ keysOnly ? 'One moment…' : 'Turning on encryption…' }}
    </p>
    <button
      type="button"
      :class="['mt-3', button({ variant: 'secondary', size: 'sm' })]"
      @click="emit('cancel')"
    >
      Cancel
    </button>
  </div>
</template>
