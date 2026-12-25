<script setup lang="ts">
/** A calendar's private address, for subscribing from other calendar apps. */
import { ref } from 'vue'
import { toast } from 'vue-sonner'
import { Copy } from '@lucide/vue'
import Modal from '~/calendar/components/modal.vue'
import { createFeed, deleteFeed } from '~/calendar/lib/store'
import { confirm } from '~/calendar/lib/dialogs'
import type { Calendar } from '~/calendar/lib/types'
import { button, field } from '~/styles'

const props = defineProps<{ calendar: Calendar }>()
defineEmits<{ close: [] }>()

const url = ref('')
const busy = ref(false)

async function make() {
  if (props.calendar.hasFeed) {
    const ok = await confirm({
      title: 'Make a new address?',
      message:
        'The current address stops working, so apps subscribed to it stop updating until you give them the new one.',
      confirmLabel: 'Make a new address',
    })
    if (!ok) return
  }
  busy.value = true
  try {
    url.value = await createFeed(props.calendar.id)
  } catch (e) {
    toast.error((e as Error).message)
  } finally {
    busy.value = false
  }
}

async function turnOff() {
  busy.value = true
  try {
    await deleteFeed(props.calendar.id)
    url.value = ''
    toast.success('The private address is off')
  } catch (e) {
    toast.error((e as Error).message)
  } finally {
    busy.value = false
  }
}

async function copy() {
  try {
    await navigator.clipboard.writeText(url.value)
    toast.success('Address copied')
  } catch {
    toast.error("Couldn't copy. Select the address and copy it.")
  }
}
</script>

<template>
  <Modal title="Subscribe from other apps" width="500px" @close="$emit('close')">
    <div class="flex flex-col gap-4 p-5 text-px-13.5 text-ink-2">
      <p class="text-pretty">
        Add {{ calendar.name }} to Google Calendar, Apple Calendar or Outlook with a private address
        (iCal). They check it for changes every few hours, and can't change events.
      </p>
      <p class="text-pretty text-muted">
        Anyone with the address can see the events, so share it only with apps you use.
      </p>
      <div v-if="url" class="flex flex-col gap-2">
        <label :class="field.wrapper">
          <span :class="field.label">Private address</span>
          <input
            :value="url"
            readonly
            :class="[field.input, 'font-mono text-px-12']"
            data-testid="feed-url"
            @focus="($event.target as HTMLInputElement).select()"
          />
        </label>
        <p class="text-px-12.5 text-muted">
          This is the only time it's shown. Copy it now; you can always make a new one.
        </p>
        <div>
          <button type="button" :class="button({ variant: 'secondary', size: 'sm' })" @click="copy">
            <Copy :size="14" /> Copy address
          </button>
        </div>
      </div>
      <p v-else-if="calendar.hasFeed" class="text-ink">
        This calendar has a private address. Make a new one to see it again (the old one stops
        working).
      </p>
    </div>
    <template #footer>
      <button
        v-if="calendar.hasFeed"
        type="button"
        :class="[button({ variant: 'quietDanger' }), 'mr-auto']"
        :disabled="busy"
        @click="turnOff"
      >
        Turn off
      </button>
      <button
        type="button"
        :class="button()"
        :disabled="busy"
        data-testid="feed-make"
        @click="make"
      >
        {{ calendar.hasFeed ? 'Make a new address' : 'Make a private address' }}
      </button>
    </template>
  </Modal>
</template>
