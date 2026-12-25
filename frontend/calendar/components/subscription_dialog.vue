<script setup lang="ts">
/** A subscribed calendar's link: when it was last read, any problem, refresh or change it. */
import { computed, ref } from 'vue'
import { DateTime } from 'luxon'
import { toast } from 'vue-sonner'
import { RefreshCw } from '@lucide/vue'
import Modal from '~/calendar/components/modal.vue'
import { refreshCalendar } from '~/calendar/lib/store'
import type { Calendar } from '~/calendar/lib/types'
import { button, field } from '~/styles'

const props = defineProps<{ calendar: Calendar }>()
const emit = defineEmits<{ close: [] }>()

const link = ref(props.calendar.sourceUrl ?? '')
const busy = ref(false)
const current = ref(props.calendar)

const updated = computed(() =>
  current.value.fetchedAt ? DateTime.fromISO(current.value.fetchedAt).toRelative() : null
)

async function run(newLink?: string) {
  busy.value = true
  try {
    current.value = await refreshCalendar(props.calendar.id, newLink)
    if (current.value.fetchError) toast.error(current.value.fetchError)
    else toast.success(newLink ? 'Link saved and read' : `${current.value.name} is up to date`)
  } catch (e) {
    toast.error((e as Error).message)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Modal :title="`${calendar.name}: subscribed calendar`" width="520px" @close="emit('close')">
    <div class="flex flex-col gap-4 px-5 py-5" data-testid="subscription-dialog">
      <p class="text-px-13.5 text-pretty text-muted">
        Its events come from the link below and are read every 30 minutes or so. They can't be
        changed here, but you can set their alarms.
      </p>
      <p v-if="current.fetchError" class="text-px-13.5 text-danger" role="alert">
        {{ current.fetchError }}
      </p>
      <p v-else-if="updated" class="text-px-13.5 text-ink-2">Last read {{ updated }}.</p>

      <form
        v-if="calendar.role === 'owner'"
        class="flex flex-col gap-3"
        @submit.prevent="run(link.trim())"
      >
        <label :class="field.wrapper">
          <span :class="field.label">Link</span>
          <input
            v-model="link"
            :class="field.input"
            type="url"
            inputmode="url"
            autocapitalize="off"
            autocomplete="off"
            spellcheck="false"
            placeholder="webcal:// or https://… .ics link"
            data-testid="subscription-link"
          />
        </label>
        <div class="flex flex-wrap gap-2">
          <button
            type="submit"
            :class="button({ variant: 'secondary' })"
            :disabled="busy || !link.trim() || link.trim() === calendar.sourceUrl"
          >
            Save link
          </button>
        </div>
      </form>
    </div>
    <template #footer>
      <button type="button" :class="button({ variant: 'secondary' })" @click="emit('close')">
        Done
      </button>
      <button
        type="button"
        :class="button()"
        :disabled="busy"
        data-testid="subscription-refresh"
        @click="run()"
      >
        <RefreshCw :size="15" :class="busy && 'animate-spin'" /> Refresh now
      </button>
    </template>
  </Modal>
</template>
