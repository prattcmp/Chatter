<script setup lang="ts">
/** Calendars other people want to share with you, until you say yes or no. */
import { ref } from 'vue'
import { toast } from 'vue-sonner'
import { Users } from '@lucide/vue'
import { acceptInvitation, declineInvitation, store } from '~/calendar/lib/store'
import type { Invitation } from '~/calendar/lib/types'
import { button } from '~/styles'

const busy = ref<number | null>(null)

async function answer(invitation: Invitation, yes: boolean) {
  busy.value = invitation.id
  try {
    if (yes) {
      await acceptInvitation(invitation)
      toast.success(`${invitation.calendar.name} is in your calendars`)
    } else {
      await declineInvitation(invitation)
    }
  } catch (error) {
    toast.error((error as Error).message)
  } finally {
    busy.value = null
  }
}

const from = (invitation: Invitation) =>
  invitation.owner.name || invitation.owner.email || 'Someone'
</script>

<template>
  <ul v-if="store.invitations.length" class="flex flex-col gap-2 px-4 pt-3">
    <li
      v-for="invitation in store.invitations"
      :key="invitation.id"
      class="flex flex-wrap items-center gap-3 rounded-ui border border-line-2 bg-card px-3.5 py-2.5 text-px-13.5"
      data-testid="calendar-invitation"
    >
      <Users :size="16" class="shrink-0 text-muted" aria-hidden="true" />
      <span class="min-w-0 flex-1 text-pretty">
        <span class="font-medium">{{ from(invitation) }}</span>
        <!-- The name can be anything they typed: the address says who it is. -->
        <template v-if="invitation.owner.name && invitation.owner.email">
          ({{ invitation.owner.email }})</template
        >
        wants to share
        <span class="font-medium">{{ invitation.calendar.name }}</span> with you{{
          invitation.role === 'edit' ? ', and you could change its events' : ''
        }}. Its events and alarms show once you accept.
      </span>
      <span class="flex gap-2">
        <button
          type="button"
          :class="button({ variant: 'secondary', size: 'sm' })"
          :disabled="busy === invitation.id"
          @click="answer(invitation, false)"
        >
          Decline
        </button>
        <button
          type="button"
          :class="button({ size: 'sm' })"
          :disabled="busy === invitation.id"
          @click="answer(invitation, true)"
        >
          Accept
        </button>
      </span>
    </li>
  </ul>
</template>
