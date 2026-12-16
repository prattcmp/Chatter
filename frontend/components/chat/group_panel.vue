<script setup lang="ts">
/**
 * A group's own settings: its name and photo, who's in it and their roles,
 * and leaving or deleting it. Everyone's app checks each change against the
 * group's roles, so these buttons only show what would be accepted anyway.
 */
import { computed, ref } from 'vue'
import { Crown, ImagePlus, LogOut, Shield, Trash2, Users } from '@lucide/vue'
import { MAX_NAME_LENGTH, type Photo, cleanName } from '@shared/chat/protocol'
import type { ChatClient } from '@shared/chat/client'
import type { Person } from '~/lib/chat'
import { photoUrl, preparePhoto } from '~/lib/images'
import { button, field } from '~/styles'

type Group = NonNullable<ReturnType<ChatClient['group']>>

const props = defineProps<{
  group: Group
  people: Person[]
  /** Our own name here, for our row. */
  selfName: string
  busy?: boolean
  error?: string | null
}>()
const emit = defineEmits<{
  rename: [name: string | null]
  photo: [photo: Photo | null]
  owner: [memberId: string]
  admin: [memberId: string, admin: boolean]
  remove: [memberId: string]
  leave: []
  delete: []
  close: []
}>()

const text = ref(props.group.name ?? '')
const photoError = ref<string | null>(null)
/** The step waiting for a second tap: 'leave', 'delete', or 'owner:id' / 'remove:id'. */
const confirming = ref<string | null>(null)

const members = computed(() => props.people.filter((p) => !p.gone))
const gone = computed(() => props.people.filter((p) => p.gone))

function rename() {
  const name = cleanName(text.value)
  if (name !== (props.group.name ?? '')) emit('rename', name || null)
}

async function pickPhoto(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  photoError.value = null
  try {
    emit('photo', await preparePhoto(file))
  } catch (error) {
    photoError.value = (error as Error).message
  }
}

function confirm(step: string, act: () => void) {
  if (confirming.value !== step) {
    confirming.value = step
    return
  }
  confirming.value = null
  act()
}

const roleLabel = (role: string | null) =>
  role === 'owner' ? 'Owner' : role === 'admin' ? 'Admin' : null
</script>

<template>
  <section
    class="absolute top-14 right-3 z-30 max-h-[calc(100%-72px)] w-[360px] max-w-[calc(100vw-24px)] overflow-y-auto rounded-card border border-line-2 bg-card p-5 shadow-xl"
    role="dialog"
    aria-label="Group settings"
    data-testid="group-panel"
    @keydown.esc="emit('close')"
  >
    <h3 class="flex items-center gap-2 text-px-15 font-semibold"><Users :size="16" /> Group</h3>

    <div class="mt-4 flex items-center gap-3">
      <img
        v-if="group.photo"
        :src="photoUrl(group.photo)"
        alt="Group photo"
        class="size-14 rounded-full object-cover"
        data-testid="group-photo"
      />
      <span
        v-else
        class="grid size-14 place-items-center rounded-full bg-paper text-muted"
        aria-hidden="true"
      >
        <Users :size="22" />
      </span>
      <div v-if="group.canSetPhoto" class="flex flex-wrap gap-2">
        <label :class="[button({ variant: 'secondary', size: 'sm' }), 'cursor-pointer']">
          <ImagePlus :size="14" /> {{ group.photo ? 'Change photo' : 'Add photo' }}
          <input
            type="file"
            accept="image/*"
            class="sr-only"
            :disabled="busy"
            data-testid="group-photo-input"
            @change="pickPhoto"
          />
        </label>
        <button
          v-if="group.photo"
          type="button"
          :class="button({ variant: 'ghost', size: 'sm' })"
          :disabled="busy"
          @click="emit('photo', null)"
        >
          Remove
        </button>
      </div>
      <p v-else class="text-px-12.5 text-pretty text-muted">
        The owner and admins can change the group photo.
      </p>
    </div>
    <p v-if="photoError" :class="field.error" role="alert">{{ photoError }}</p>

    <form v-if="group.canRename" :class="['mt-4', field.wrapper]" @submit.prevent="rename">
      <label :class="field.label" for="groupName">Group name</label>
      <div class="flex gap-2">
        <input
          id="groupName"
          v-model="text"
          name="groupName"
          type="text"
          autocomplete="off"
          :maxlength="MAX_NAME_LENGTH"
          placeholder="No name"
          :class="[field.input, 'flex-1']"
          data-testid="group-name"
        />
        <button
          type="submit"
          :class="button({ size: 'sm' })"
          :disabled="busy || cleanName(text) === (group.name ?? '')"
        >
          Save
        </button>
      </div>
    </form>

    <h4 class="mt-5 text-px-13 font-semibold">{{ members.length + 1 }} people</h4>
    <ul class="mt-2 flex flex-col gap-2" data-testid="group-members">
      <li class="flex items-center gap-2 text-px-13.5">
        <span class="min-w-0 flex-1 truncate">{{ selfName }} (you)</span>
        <span v-if="roleLabel(group.role)" class="text-px-12 text-muted">{{
          roleLabel(group.role)
        }}</span>
      </li>
      <li
        v-for="person in members"
        :key="person.memberId"
        class="flex flex-col gap-1.5"
        data-testid="group-member"
      >
        <div class="flex items-center gap-2 text-px-13.5">
          <img
            v-if="person.avatar"
            :src="photoUrl(person.avatar)"
            alt=""
            class="size-6 rounded-full object-cover"
          />
          <span class="min-w-0 flex-1 truncate">{{ person.name }}</span>
          <span
            v-if="roleLabel(person.role)"
            class="flex items-center gap-1 text-px-12 text-muted"
            data-testid="member-role"
          >
            <Crown v-if="person.role === 'owner'" :size="12" />
            <Shield v-else :size="12" />
            {{ roleLabel(person.role) }}
          </span>
          <span v-else-if="!person.joined" class="text-px-12 text-subtle">Invited</span>
        </div>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-if="group.can(person.memberId).owner"
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            :disabled="busy"
            data-testid="make-owner"
            @click="confirm(`owner:${person.memberId}`, () => emit('owner', person.memberId))"
          >
            {{ confirming === `owner:${person.memberId}` ? 'Tap again to confirm' : 'Make owner' }}
          </button>
          <button
            v-if="group.can(person.memberId).admin"
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            :disabled="busy"
            data-testid="make-admin"
            @click="emit('admin', person.memberId, true)"
          >
            Make admin
          </button>
          <button
            v-if="group.can(person.memberId).unadmin"
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            :disabled="busy"
            data-testid="remove-admin"
            @click="emit('admin', person.memberId, false)"
          >
            Remove as admin
          </button>
          <button
            v-if="group.can(person.memberId).remove"
            type="button"
            :class="[button({ variant: 'secondary', size: 'sm' }), 'text-danger!']"
            :disabled="busy"
            data-testid="remove-member"
            @click="confirm(`remove:${person.memberId}`, () => emit('remove', person.memberId))"
          >
            {{
              confirming === `remove:${person.memberId}`
                ? 'Tap again to remove'
                : 'Remove from group'
            }}
          </button>
        </div>
      </li>
    </ul>
    <p v-if="confirming?.startsWith('owner:')" class="mt-2 text-px-12.5 text-pretty text-muted">
      You'll become an admin, and only the new owner can change that.
    </p>
    <p v-if="gone.length" class="mt-3 text-px-12.5 text-pretty text-muted">
      No longer here: {{ gone.map((p) => p.name).join(', ') }}
    </p>

    <p v-if="error" :class="['mt-3', field.error]" role="alert">{{ error }}</p>

    <div
      v-if="group.canLeave || group.canDelete"
      class="mt-5 flex flex-col gap-2 border-t border-line pt-4"
    >
      <template v-if="group.canLeave">
        <button
          type="button"
          :class="[button({ variant: 'secondary', size: 'sm' }), 'self-start text-danger!']"
          :disabled="busy"
          data-testid="leave-group"
          @click="confirm('leave', () => emit('leave'))"
        >
          <LogOut :size="14" />
          {{ confirming === 'leave' ? 'Tap again to leave' : 'Leave group' }}
        </button>
        <p class="text-px-12.5 text-pretty text-muted">
          You'll stop getting messages here. What's already here stays until you delete it.
        </p>
      </template>
      <template v-if="group.canDelete">
        <button
          type="button"
          :class="[button({ variant: 'secondary', size: 'sm' }), 'self-start text-danger!']"
          :disabled="busy"
          data-testid="delete-group"
          @click="confirm('delete', () => emit('delete'))"
        >
          <Trash2 :size="14" />
          {{ confirming === 'delete' ? 'Tap again to delete' : 'Delete group' }}
        </button>
        <p class="text-px-12.5 text-pretty text-muted">
          Deletes every message here for everyone, and ends the group. As the owner you can't leave;
          make someone else owner first if you'd rather go.
        </p>
      </template>
    </div>
    <div class="mt-4">
      <button
        type="button"
        :class="button({ variant: 'ghost', size: 'sm' })"
        @click="emit('close')"
      >
        Close
      </button>
    </div>
  </section>
</template>
