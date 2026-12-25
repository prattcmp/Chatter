<script setup lang="ts">
/** Who a calendar is shared with, and sharing it with someone else. */
import { onMounted, ref } from 'vue'
import { toast } from 'vue-sonner'
import { Trash2, UserPlus } from '@lucide/vue'
import Modal from '~/calendar/components/modal.vue'
import { addShare, changeShare, listShares, removeShare } from '~/calendar/lib/store'
import { ApiError } from '~/calendar/lib/http'
import type { Calendar, Share } from '~/calendar/lib/types'
import { button, field, iconButton } from '~/styles'

const props = defineProps<{ calendar: Calendar }>()
defineEmits<{ close: [] }>()

const shares = ref<Share[]>([])
const loading = ref(true)
const error = ref('')
const email = ref('')
const role = ref<Share['role']>('view')
const busy = ref(false)

onMounted(async () => {
  try {
    shares.value = await listShares(props.calendar.id)
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    loading.value = false
  }
})

async function add() {
  error.value = ''
  busy.value = true
  try {
    const share = await addShare(props.calendar.id, email.value.trim(), role.value)
    shares.value = [...shares.value.filter((s) => s.id !== share.id), share]
    toast.success(`Waiting for ${share.email} to accept`)
    email.value = ''
  } catch (e) {
    error.value =
      e instanceof ApiError ? (Object.values(e.fields)[0] ?? e.message) : (e as Error).message
  } finally {
    busy.value = false
  }
}

async function setRole(share: Share, value: Share['role']) {
  try {
    const updated = await changeShare(props.calendar.id, share.id, value)
    share.role = updated.role
  } catch (e) {
    toast.error((e as Error).message)
  }
}

async function remove(share: Share) {
  try {
    await removeShare(props.calendar.id, share.id)
    shares.value = shares.value.filter((s) => s.id !== share.id)
    toast.success(`${share.email} no longer has ${props.calendar.name}`)
  } catch (e) {
    toast.error((e as Error).message)
  }
}
</script>

<template>
  <Modal :title="`Share ${calendar.name}`" width="480px" @close="$emit('close')">
    <div class="flex flex-col gap-5 p-5">
      <form class="flex flex-col gap-2.5" @submit.prevent="add">
        <p class="text-px-13.5 text-pretty text-ink-2">
          It waits in their Calendar tab until they accept it. If they don't use Chatter yet, it's
          there once they sign up with this email. Chatter doesn't email them: let them know.
        </p>
        <div class="flex gap-2 max-[480px]:flex-col">
          <input
            v-model="email"
            type="email"
            required
            placeholder="name@example.com"
            :class="[field.input, 'min-w-0 flex-1']"
            aria-label="Email"
            data-autofocus
            data-testid="share-email"
          />
          <select v-model="role" :class="[field.input, 'w-auto']" aria-label="Access">
            <option value="view">Can view</option>
            <option value="edit">Can edit</option>
          </select>
          <button
            type="submit"
            :class="button()"
            :disabled="busy || !email.trim()"
            data-testid="share-add"
          >
            <UserPlus :size="15" /> Share
          </button>
        </div>
        <p v-if="error" :class="field.error" role="alert">{{ error }}</p>
      </form>

      <div>
        <h3 class="mb-2 text-px-13 font-medium">Shared with</h3>
        <p v-if="loading" class="text-px-13.5 text-muted">Loading…</p>
        <p v-else-if="!shares.length" class="text-px-13.5 text-muted">Only you, so far.</p>
        <ul v-else class="flex flex-col divide-y divide-line rounded-card border border-line">
          <li v-for="share in shares" :key="share.id" class="flex items-center gap-2 px-3 py-2">
            <span class="min-w-0 flex-1 truncate text-sm">{{ share.email }}</span>
            <select
              :value="share.role"
              :class="[field.input, 'h-9 w-auto']"
              :aria-label="`Access for ${share.email}`"
              @change="setRole(share, ($event.target as HTMLSelectElement).value as Share['role'])"
            >
              <option value="view">Can view</option>
              <option value="edit">Can edit</option>
            </select>
            <button
              type="button"
              :class="iconButton"
              :aria-label="`Stop sharing with ${share.email}`"
              @click="remove(share)"
            >
              <Trash2 :size="15" />
            </button>
          </li>
        </ul>
      </div>
    </div>
  </Modal>
</template>
