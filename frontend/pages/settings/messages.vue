<script setup lang="ts">
// Settings → Messages. Who can send you chat requests is kept on the server,
// so requests you turn away don't notify you, and so is your optional
// username, so people can find you by it. Everything else (your
// allowlist, images, how long your messages last) is in the encrypted vault,
// so the server never learns it and the keys have to be unlocked here.
import { computed, onMounted, ref, watch } from 'vue'
import { useAppState } from '~/lib/app_state'
import { Form, Link } from '~/components/navigation'
import { X } from '@lucide/vue'
import { toast } from 'vue-sonner'
import type { ImageSetting, MessageRequests } from '@shared/chat/client'
import { FOLLOW_UPS, type FollowUpId, type FollowUpSettings } from '@shared/chat/follow_ups'
import { canFollowUp } from '~/lib/native'
import type { Photo, Retention } from '@shared/chat/protocol'
import { photoUrl, preparePhoto } from '~/lib/images'
import { USERNAME_MAX } from '@shared/username'
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import RetentionSelect from '~/components/chat/retention_select.vue'
import Section from '~/components/section.vue'
import { useChat } from '~/composables/use_chat'
import { useE2ee } from '~/composables/use_e2ee'
import { button, field, iconButton, link } from '~/styles'

defineOptions({ layout: [AppLayout, SettingsLayout] })
const props = defineProps<{ messageRequests: MessageRequests; username: string | null }>()

const appState = useAppState()
const { client, status, error, open } = useE2ee()
const { chat, version, failed, start, run } = useChat()

const load = () => open(appState.user!).catch((e) => console.warn(e))
onMounted(load)

function startChats() {
  if (status.value !== 'ready' || !client.value) return
  start(client.value, appState.user!.fullName ?? '').catch((e) => console.warn(e))
}
watch(status, startChats, { immediate: true })

async function retry() {
  await load()
  startChats()
}

const needsUnlock = computed(() => ['new', 'locked', 'pin'].includes(status.value))

/* -------------------------------- Username -------------------------------- */

/** As typed; back to the saved one whenever the page's data changes. */
const usernameInput = ref(props.username ?? '')
watch(
  () => props.username,
  (saved) => (usernameInput.value = saved ?? '')
)
const typedUsername = () => usernameInput.value.trim().replace(/^@/, '').toLowerCase()
const usernameChanged = computed(() => typedUsername() !== (props.username ?? ''))

/* ----------------------------- Profile picture ---------------------------- */

const avatar = computed(() => (void version.value, chat.value?.avatar() ?? null))
const savingAvatar = ref(false)
const avatarError = ref<string | null>(null)

async function saveAvatar(photo: Photo | null) {
  savingAvatar.value = true
  try {
    await run((c) => c.setAvatar(photo))
    toast.success(photo ? 'Profile picture saved.' : 'Profile picture removed.')
  } catch {
    avatarError.value = "Couldn't save that. Please try again."
  } finally {
    savingAvatar.value = false
  }
}

async function pickAvatar(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  avatarError.value = null
  try {
    await saveAvatar(await preparePhoto(file))
  } catch (e) {
    avatarError.value = (e as Error).message
  }
}

/* -------------------------------- Requests -------------------------------- */

const REQUEST_OPTIONS: { value: MessageRequests; label: string; hint: string }[] = [
  {
    value: 'open',
    label: 'Show requests with their messages',
    hint: 'New chats appear right away, messages and all.',
  },
  {
    value: 'ask',
    label: 'Ask me first',
    hint: "You see who it's from, and their messages once you accept. If you decline, they aren't told.",
  },
  {
    value: 'block',
    label: 'Turn all requests away',
    hint: "New chats are dropped without notifying you, and the sender isn't told. Chats you're already in carry on.",
  },
]
const requests = ref<MessageRequests>(props.messageRequests)

/* -------------------------------- Allowlist ------------------------------- */

const allowlist = computed(() => (void version.value, chat.value?.allowlist() ?? []))
const newEntry = ref('')
const entryError = ref<string | null>(null)
const savingList = ref(false)

async function saveList(next: string[]) {
  entryError.value = null
  savingList.value = true
  try {
    await run((c) => c.setAllowlist(next))
    return true
  } catch (e) {
    entryError.value = (e as Error).message || "Couldn't save that. Please try again."
    return false
  } finally {
    savingList.value = false
  }
}

async function addEntry() {
  const entry = newEntry.value.trim()
  if (!entry) return
  if (await saveList([...allowlist.value, entry])) newEntry.value = ''
}

/* ------------------------------ Contact cards ----------------------------- */

const turningOffCards = ref(false)

async function turnOffCards() {
  turningOffCards.value = true
  try {
    await run((c) => c.turnOffCards())
    toast.success('Old contact cards are off.')
  } catch {
    toast.error("Couldn't turn them off. Please try again.")
  } finally {
    turningOffCards.value = false
  }
}

/* --------------------------------- Images --------------------------------- */

const IMAGE_OPTIONS: { value: ImageSetting; label: string; hint: string }[] = [
  {
    value: 'auto',
    label: 'Show images and videos automatically',
    hint: 'They are downloaded and kept in your encrypted vault as they arrive.',
  },
  {
    value: 'ask',
    label: 'Ask me for each one',
    hint: 'Nothing is downloaded until you tap "Show image" or "Download video". Declining deletes it, and the sender isn\'t told.',
  },
  {
    value: 'block',
    label: 'Block all images and videos',
    hint: "They are deleted without being downloaded, and the sender isn't told. Texts still arrive.",
  },
]
const savingImages = ref(false)
const chosenImages = ref<ImageSetting>('auto')
const images = computed(() =>
  savingImages.value ? chosenImages.value : (void version.value, chat.value?.images() ?? 'auto')
)

async function saveImages(value: ImageSetting) {
  chosenImages.value = value
  savingImages.value = true
  try {
    await run((c) => c.setImages(value))
    toast.success('Saved.')
  } catch {
    toast.error("Couldn't save that. Please try again.")
  } finally {
    savingImages.value = false
  }
}

/* -------------------------- Disappearing messages ------------------------- */

const saving = ref(false)
/** Shown while it's being saved. */
const chosen = ref<Retention>(null)
const retention = computed(() =>
  saving.value ? chosen.value : (void version.value, chat.value?.defaultRetention() ?? null)
)

async function save(value: Retention = null) {
  chosen.value = value
  saving.value = true
  try {
    await run((c) => c.setDefaultRetention(value))
    toast.success('Saved.')
  } catch {
    toast.error("Couldn't save that. Please try again.")
  } finally {
    saving.value = false
  }
}

/* ---------------------- Reminders about unread messages -------------------- */

/**
 * Only in the iOS app (versions that can remind). Kept on this phone, not
 * in the vault: each phone chooses, and nothing about it reaches the server.
 */
const remindable = canFollowUp()
const followUps = ref<FollowUpSettings | null>(null)
const savingFollowUps = ref(false)

watch(
  [chat, version],
  async () => {
    if (!remindable || savingFollowUps.value) return
    const shown = followUps.value
    const saved = (await chat.value?.followUpSettings()) ?? null
    // A choice made while this was read is newer.
    if (followUps.value === shown) followUps.value = saved
  },
  { immediate: true }
)

async function saveFollowUp(id: FollowUpId, on: boolean) {
  if (!followUps.value) return
  const before = followUps.value
  const next = { ...before, [id]: on }
  followUps.value = next
  savingFollowUps.value = true
  try {
    await run((c) => c.setFollowUpSettings(next))
    toast.success('Saved.')
  } catch {
    followUps.value = before
    toast.error("Couldn't save that. Please try again.")
  } finally {
    savingFollowUps.value = false
  }
}
</script>

<template>
  <Section
    title="Username"
    description="Optional. People can start a chat with you by typing @ and your username, instead of your email or phone number. Each username belongs to one person. It can't be used to sign in."
  >
    <div class="flex max-w-lg flex-col gap-3">
      <Form
        v-slot="{ processing, errors }"
        route="messages.update_username"
        class="flex flex-col gap-1.5"
      >
        <label :class="field.label" for="username">Username</label>
        <div class="flex gap-2">
          <div class="relative min-w-0 flex-1">
            <span
              class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted"
              aria-hidden="true"
              >@</span
            >
            <input
              id="username"
              v-model="usernameInput"
              name="username"
              type="text"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              :maxlength="USERNAME_MAX + 1"
              placeholder="yourname"
              :class="[field.input, 'w-full pl-7']"
              :aria-invalid="errors.username ? 'true' : 'false'"
              aria-describedby="username-hint"
              data-testid="username-input"
            />
          </div>
          <button
            type="submit"
            :class="button({ size: 'sm' })"
            :disabled="processing || !usernameInput.trim() || !usernameChanged"
            aria-label="Save username"
            data-testid="username-save"
          >
            Save
          </button>
        </div>
        <span v-if="errors.username" :class="field.error" role="alert" data-testid="username-error">
          {{ errors.username }}
        </span>
        <span id="username-hint" :class="field.hint">
          3 to {{ USERNAME_MAX }} letters, numbers or underscores, starting with a letter. Capitals
          don't count, so @Ada and @ada are the same. If you change or remove it, nobody else can
          take your old one for 30 days, and you can take it back. Chats you're already in carry on
          either way.
        </span>
      </Form>
      <Form v-if="username" v-slot="{ processing }" route="messages.remove_username">
        <button
          type="submit"
          :class="button({ variant: 'ghost', size: 'sm' })"
          :disabled="processing"
          data-testid="username-remove"
        >
          Remove username
        </button>
      </Form>
    </div>
  </Section>

  <Section
    title="Profile picture"
    description="Shown next to your name in chats where you use your account name, starting with your next message in each. Never in chats under another name. It's sent encrypted, like your messages."
  >
    <p v-if="needsUnlock" class="text-sm text-muted">
      <Link route="chats" :class="link">Unlock your chats</Link> to change it.
    </p>
    <div v-else-if="!chat && (error || failed)" class="text-sm text-muted">
      Couldn't load your profile picture.
      <button type="button" :class="['mt-3 block', button({ size: 'sm' })]" @click="retry">
        Try again
      </button>
    </div>
    <p v-else-if="!chat" class="text-sm text-muted">Loading…</p>
    <div v-else class="flex flex-wrap items-center gap-4">
      <img
        v-if="avatar"
        :src="photoUrl(avatar)"
        alt="Your profile picture"
        class="size-16 rounded-full object-cover"
        data-testid="avatar-preview"
      />
      <span
        v-else
        class="grid size-16 place-items-center rounded-full bg-paper text-px-12 text-muted"
      >
        None
      </span>
      <label :class="[button({ variant: 'secondary', size: 'sm' }), 'cursor-pointer']">
        {{ avatar ? 'Change picture' : 'Add a picture' }}
        <input
          type="file"
          accept="image/*"
          class="sr-only"
          :disabled="savingAvatar"
          data-testid="avatar-input"
          @change="pickAvatar"
        />
      </label>
      <button
        v-if="avatar"
        type="button"
        :class="button({ variant: 'ghost', size: 'sm' })"
        :disabled="savingAvatar"
        data-testid="avatar-remove"
        @click="saveAvatar(null)"
      >
        Remove
      </button>
      <p v-if="avatarError" :class="['w-full', field.error]" role="alert">{{ avatarError }}</p>
    </div>
  </Section>

  <Section
    title="Message requests"
    description="What happens when someone you haven't chatted with starts a chat with you."
  >
    <Form
      v-slot="{ processing }"
      route="messages.update_requests"
      class="flex max-w-lg flex-col gap-4"
    >
      <fieldset class="flex flex-col gap-3">
        <legend class="sr-only">Message requests</legend>
        <label
          v-for="option in REQUEST_OPTIONS"
          :key="option.value"
          class="flex cursor-pointer gap-3"
        >
          <input
            v-model="requests"
            type="radio"
            name="messageRequests"
            :value="option.value"
            class="mt-1 accent-brand"
            :data-testid="`requests-${option.value}`"
          />
          <span class="flex flex-col gap-0.5">
            <span class="text-sm font-medium">{{ option.label }}</span>
            <span :class="field.hint">{{ option.hint }}</span>
          </span>
        </label>
      </fieldset>
      <div>
        <button
          type="submit"
          :class="button({ size: 'sm' })"
          :disabled="processing || requests === messageRequests"
        >
          Save
        </button>
      </div>
    </Form>
  </Section>

  <Section
    v-if="remindable"
    title="Reminders for unread messages"
    description="Another notification when a message in a chat that notifies this iPhone is still unread after a while. This iPhone keeps track of what you've read; Apple and our server never learn it."
  >
    <p v-if="needsUnlock" class="text-sm text-muted">
      <Link route="chats" :class="link">Unlock your chats</Link> to change this.
    </p>
    <div v-else-if="!chat && (error || failed)" class="text-sm text-muted">
      Couldn't load this setting.
      <button type="button" :class="['mt-3 block', button({ size: 'sm' })]" @click="retry">
        Try again
      </button>
    </div>
    <p v-else-if="!chat || !followUps" class="text-sm text-muted">Loading…</p>
    <fieldset v-else class="flex max-w-lg flex-col gap-3" :disabled="savingFollowUps">
      <legend class="sr-only">Remind me after</legend>
      <label
        v-for="option in FOLLOW_UPS"
        :key="option.id"
        class="flex cursor-pointer items-center gap-3"
      >
        <input
          type="checkbox"
          class="accent-brand"
          :checked="followUps[option.id]"
          :data-testid="`follow-up-${option.id}`"
          @change="saveFollowUp(option.id, ($event.target as HTMLInputElement).checked)"
        />
        <span class="text-sm font-medium">After {{ option.label }}</span>
      </label>
      <span :class="field.hint">
        After 10 minutes, you're reminded about each message. The later reminders count from the
        oldest message in the chat that you haven't read, so a chat with several unread messages
        reminds you once each time.
      </span>
    </fieldset>
  </Section>

  <Section
    title="Allowlist"
    description="Chats from these emails, phone numbers and usernames skip the request step. It only works when they write under their account name and have verified that address with us. Your list is encrypted: we never see it."
  >
    <p v-if="needsUnlock" class="text-sm text-muted">
      Your allowlist is encrypted.
      <Link route="chats" :class="link">Unlock your chats</Link> to change it.
    </p>
    <div v-else-if="!chat && (error || failed)" class="text-sm text-muted">
      Couldn't load your allowlist.
      <button type="button" :class="['mt-3 block', button({ size: 'sm' })]" @click="retry">
        Try again
      </button>
    </div>
    <p v-else-if="!chat" class="text-sm text-muted">Loading…</p>
    <div v-else class="flex max-w-lg flex-col gap-4">
      <ul v-if="allowlist.length" class="flex flex-col gap-1" data-testid="allowlist">
        <li
          v-for="address in allowlist"
          :key="address"
          class="flex items-center justify-between gap-2 rounded-ui border border-line px-3 py-1.5 text-sm"
        >
          <span class="truncate">{{ address }}</span>
          <button
            type="button"
            :class="iconButton"
            :aria-label="`Remove ${address}`"
            :disabled="savingList"
            @click="saveList(allowlist.filter((a) => a !== address))"
          >
            <X :size="14" />
          </button>
        </li>
      </ul>
      <form class="flex flex-col gap-1.5" @submit.prevent="addEntry">
        <label :class="field.label" for="allowlistEntry"
          >Add an email, phone number or @username</label
        >
        <div class="flex gap-2">
          <input
            id="allowlistEntry"
            v-model="newEntry"
            type="text"
            autocomplete="off"
            autocapitalize="off"
            placeholder="name@example.com, +1 555 123 4567 or @name"
            :class="[field.input, 'min-w-0 flex-1']"
            :aria-invalid="entryError ? 'true' : 'false'"
          />
          <button
            type="submit"
            :class="button({ size: 'sm' })"
            :disabled="savingList || !newEntry.trim()"
          >
            Add
          </button>
        </div>
        <span v-if="entryError" :class="field.error">{{ entryError }}</span>
        <span :class="field.hint">
          When you write to someone under your account name, their browser can check your verified
          email, phone number or username against their allowlist the same way.
        </span>
      </form>
    </div>
  </Section>

  <Section
    title="Contact cards"
    description="When you write under your account name, the people in that chat get a card that lets them start a new chat with you later, without knowing your email or number. If one went further than you meant, you can turn off every card handed out so far."
  >
    <p v-if="needsUnlock" class="text-sm text-muted">
      <Link route="chats" :class="link">Unlock your chats</Link> to turn off old cards.
    </p>
    <div v-else-if="!chat && (error || failed)" class="text-sm text-muted">
      Couldn't load your chats.
      <button type="button" :class="['mt-3 block', button({ size: 'sm' })]" @click="retry">
        Try again
      </button>
    </div>
    <p v-else-if="!chat" class="text-sm text-muted">Loading…</p>
    <div v-else class="flex max-w-lg flex-col gap-1.5">
      <div>
        <button
          type="button"
          :class="button({ size: 'sm' })"
          :disabled="turningOffCards"
          data-testid="cards-off"
          @click="turnOffCards"
        >
          Turn off old cards
        </button>
      </div>
      <span :class="field.hint">
        Chats you're already in carry on. People with an old card can still reach you at your email,
        number or username if they know it.
      </span>
    </div>
  </Section>

  <Section
    title="Images and videos"
    description="Images and videos people send you. It applies to ones you haven't seen yet, too. Your choice is encrypted: we never see it."
  >
    <p v-if="needsUnlock" class="text-sm text-muted">
      This setting is encrypted.
      <Link route="chats" :class="link">Unlock your chats</Link> to change it.
    </p>
    <div v-else-if="!chat && (error || failed)" class="text-sm text-muted">
      Couldn't load this setting.
      <button type="button" :class="['mt-3 block', button({ size: 'sm' })]" @click="retry">
        Try again
      </button>
    </div>
    <p v-else-if="!chat" class="text-sm text-muted">Loading…</p>
    <fieldset v-else class="flex max-w-lg flex-col gap-3" :disabled="savingImages">
      <legend class="sr-only">Images and videos</legend>
      <label v-for="option in IMAGE_OPTIONS" :key="option.value" class="flex cursor-pointer gap-3">
        <input
          type="radio"
          name="images"
          :value="option.value"
          :checked="images === option.value"
          class="mt-1 accent-brand"
          :data-testid="`images-${option.value}`"
          @change="saveImages(option.value)"
        />
        <span class="flex flex-col gap-0.5">
          <span class="text-sm font-medium">{{ option.label }}</span>
          <span :class="field.hint">{{ option.hint }}</span>
        </span>
      </label>
    </fieldset>
  </Section>

  <Section
    title="Disappearing messages"
    description="Messages you send are deleted for everyone this long after you send them, even if they haven't been read."
  >
    <p v-if="needsUnlock" class="text-sm text-muted">
      This setting is encrypted.
      <Link route="chats" :class="link">Unlock your chats</Link> to change it.
    </p>
    <div v-else-if="!chat && (error || failed)" class="text-sm text-muted">
      Couldn't load this setting.
      <button type="button" :class="['mt-3 block', button({ size: 'sm' })]" @click="retry">
        Try again
      </button>
    </div>
    <p v-else-if="!chat" class="text-sm text-muted">Loading…</p>
    <div v-else :class="field.wrapper">
      <label :class="field.label" for="defaultRetention">Delete my messages after</label>
      <RetentionSelect
        id="defaultRetention"
        name="defaultRetention"
        :class="[field.input, 'max-w-[320px]']"
        :model-value="retention"
        :disabled="saving"
        @update:model-value="save"
      />
      <span :class="field.hint">
        For new messages. You can choose something else for one chat or one message. Other people
        choose how long their own messages last.
      </span>
    </div>
  </Section>
</template>
