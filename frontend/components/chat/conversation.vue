<script setup lang="ts">
/**
 * One open chat, or a draft of a new one (`chatId` null). Remounted for each
 * chat. Editing the "To:" chips opens the existing chat with exactly those
 * people, or a new draft. Nothing is created or sent until the first
 * message, so typing addresses never contacts anyone.
 */
import { computed, ref, watch } from 'vue'
import { Head, usePage } from '@inertiajs/vue3'
import { Bell, BellOff, ShieldCheck, Timer, UserPen } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { type Retention, expiresAt, isGone, newRef } from '@shared/chat/protocol'
import { isE164 } from '@shared/phone'
import Composer from '~/components/chat/composer.vue'
import type { BubbleImage } from '~/components/chat/image_bubble.vue'
import MessageList, { type Bubble } from '~/components/chat/message_list.vue'
import NamePanel from '~/components/chat/name_panel.vue'
import NotifyPrompt from '~/components/chat/notify_prompt.vue'
import RetentionPanel from '~/components/chat/retention_panel.vue'
import RecipientsBar from '~/components/chat/recipients_bar.vue'
import RequestPanel from '~/components/chat/request_panel.vue'
import VerifyPanel from '~/components/chat/verify_panel.vue'
import type { OutgoingImage } from '@shared/chat/client'
import { useChat } from '~/composables/use_chat'
import { ApiError } from '~/lib/e2ee/api'
import { prepareImage } from '~/lib/images'
import {
  type ChatPageProps,
  type Chip,
  chipFor,
  pendingDraft,
  recipientOf,
  retentionLabel,
  showChat,
  sidebarCollapsed,
  titleOf,
} from '~/lib/chat'
import { canNotify, enablePushNotifications } from '~/lib/native'
import { iconButton, link } from '~/styles'

const props = defineProps<{
  chatId: string | null
  phoneCountry: ChatPageProps['phoneCountry']
}>()
const page = usePage()
const user = computed(() => page.props.user!)
const accountName = computed(() => user.value.fullName ?? 'Someone')
const own = computed(() =>
  [user.value.email?.toLowerCase(), user.value.phone].filter((a): a is string => !!a)
)
const { chat, version, unsent, run } = useChat()

const record = computed(
  () => (void version.value, props.chatId ? (chat.value?.record(props.chatId) ?? null) : null)
)
const people = computed(
  () => (void version.value, props.chatId ? (chat.value?.people(props.chatId) ?? []) : [])
)

/* -------------------------------- Requests -------------------------------- */

/** Someone else's new chat, not accepted yet: only who it's from shows. */
const isRequest = computed(() => record.value?.request === 'pending')
const answering = ref(false)

async function answerRequest(accept: boolean) {
  const chatId = props.chatId!
  answering.value = true
  try {
    await run((client) => (accept ? client.acceptRequest(chatId) : client.declineRequest(chatId)))
    if (!accept) {
      toast.success('Request declined.')
      showChat(null)
    }
  } catch {
    toast.error("Couldn't save that. Please try again.")
  } finally {
    answering.value = false
  }
}

/* ------------------------------- Recipients ------------------------------- */

const draft = props.chatId ? null : pendingDraft.value
const draftChips = ref<Chip[]>(draft?.chips ?? [])
const chips = computed(() => (props.chatId ? people.value.map(chipFor) : draftChips.value))
const contacts = computed<Chip[]>(
  () => (
    void version.value,
    (chat.value?.contacts() ?? []).map((c) => ({ kind: 'card', token: c.card!, label: c.label }))
  )
)

function startDraft(next: Chip[], chooseName = false) {
  const known = next.filter((c) => c.kind !== 'member')
  if (known.length < next.length) {
    toast.info("People you only know from this chat can't be added to another one.")
  }
  pendingDraft.value = { chips: known, chooseName }
  showChat(null)
}

function onChips(next: Chip[]) {
  // A draft under another name is always a new chat.
  const existing =
    draftName.value === null && next.length && next.every((c) => c.kind !== 'member')
      ? chat.value?.find(next.map(recipientOf))
      : null
  if (existing) {
    pendingDraft.value = null
    if (existing !== props.chatId) showChat(existing)
  } else if (props.chatId) startDraft(next)
  else draftChips.value = next
}

/* ---------------------------------- Name ---------------------------------- */

const draftName = ref<string | null>(null)
const showName = ref(draft?.chooseName ?? false)
const savingName = ref(false)
const nameError = ref<string | null>(null)
const name = computed(() => (props.chatId ? (record.value?.name ?? null) : draftName.value))

async function saveName(next: string | null) {
  nameError.value = null
  const chatId = props.chatId
  if (!chatId) {
    draftName.value = next
    showName.value = false
    return
  }
  savingName.value = true
  try {
    await run((client) => client.rename(chatId, next))
    showName.value = false
  } catch {
    nameError.value = "Couldn't reach everyone yet. It'll be sent when you're back online."
  } finally {
    savingName.value = false
  }
}

/* -------------------------- Disappearing messages ------------------------- */

const draftRetention = ref<Retention>()
const showRetention = ref(false)
const savingRetention = ref(false)
const defaultRetention = computed(
  () => (void version.value, chat.value?.defaultRetention() ?? null)
)
/** Undefined follows the default. */
const chatRetention = computed(() =>
  props.chatId ? record.value?.retention : draftRetention.value
)
/** How long our next message lasts, unless the composer says otherwise. */
const retention = computed(() =>
  chatRetention.value === undefined ? defaultRetention.value : chatRetention.value
)

async function saveRetention(next: Retention | undefined) {
  const chatId = props.chatId
  if (!chatId) {
    draftRetention.value = next
    return
  }
  savingRetention.value = true
  try {
    await run((client) => client.setRetention(chatId, next))
  } catch {
    toast.error("Couldn't save that. Please try again.")
  } finally {
    savingRetention.value = false
  }
}

async function deleteMessage({ id, memberId }: Bubble) {
  const chatId = props.chatId
  if (!chatId) return
  try {
    await run((client) => client.deleteMessage(chatId, memberId, id))
  } catch {
    // Already gone here: the rest goes out by itself.
    const message = all.value.find((m) => m.memberId === memberId && m.payload.ref === id)
    if (message && !isGone(message.payload)) {
      toast.error("Couldn't delete that message. Please try again.")
    }
  }
}

/* ------------------------------ Notifications ----------------------------- */

/** Null outside the iOS app, and until this phone is part of the chat. */
const notify = ref<'on' | 'off' | 'ask' | null>(null)
const askAgain = ref(false)
const savingNotify = ref(false)

watch(
  [version, chat],
  async () => {
    if (props.chatId && canNotify()) {
      notify.value = (await chat.value?.notifications(props.chatId)) ?? null
    }
  },
  { immediate: true }
)

async function setNotify(on: boolean) {
  const chatId = props.chatId!
  savingNotify.value = true
  try {
    const token = on ? await enablePushNotifications() : null
    if (on && !token) {
      toast.error("Allow notifications for Chatter in your iPhone's Settings first.")
      return
    }
    await run((client) => client.setNotifications(chatId, token))
    askAgain.value = false
  } catch {
    toast.error("Couldn't change notifications. Please try again.")
  } finally {
    savingNotify.value = false
  }
}

/* -------------------------------- Messages -------------------------------- */

const PAGE = 100
const shown = ref(PAGE)
const showVerify = ref(false)
const failure = ref<string | null>(null)
/** On screen at once, until the client has saved them. */
const sending = ref<
  {
    ref: string
    body: string
    sentAt: string
    ttl: Retention
    image?: { url: string; width: number; height: number; bytes: number }
  }[]
>([])

const all = computed(
  () => (void version.value, props.chatId ? (chat.value?.messages(props.chatId) ?? []) : [])
)

const bubbles = computed<Bubble[]>(() => {
  const labels = new Map(people.value.map((p) => [p.memberId, p.name]))
  const selfId = record.value?.selfId
  const last = new Map<string, { name: string; account: boolean }>()
  const out: Bubble[] = []
  for (const { memberId, payload, imageState } of all.value) {
    const mine = memberId === selfId
    const before = last.get(memberId)
    last.set(memberId, { name: payload.name, account: payload.card !== null })
    const base = { id: payload.ref, memberId, mine, sentAt: payload.sentAt }
    if (payload.type === 'name') {
      // Don't repeat someone's account name after they stopped using it.
      const who = mine ? null : before && !before.account ? before.name : 'A member'
      const notice = who ? `${who} is now ${payload.name}` : `You're now ${payload.name}`
      if (before?.name !== payload.name) out.push({ ...base, body: '', notice })
      continue
    }
    const status = mine && unsent.value.has(payload.ref) ? 'pending' : undefined
    const label = labels.get(memberId) ?? 'Someone'
    if (payload.type === 'image') {
      const expiry = expiresAt(payload)
      if (expiry !== null && expiry <= Date.now()) continue
      // Blocked or declined: a note stays. Deleted by its sender: nothing does.
      const noted = imageState === 'blocked' || imageState === 'declined'
      if (isGone(payload) && !noted) continue
      const { width = 4, height = 3, bytes = 0 } = payload.image ?? {}
      const image: BubbleImage = {
        chatId: payload.chatId,
        state: imageState ?? 'waiting',
        width,
        height,
        bytes,
      }
      out.push({ ...base, label, body: payload.body, status, expiresAt: expiry, image })
      continue
    }
    if (payload.type !== 'text' || isGone(payload)) continue
    out.push({ ...base, label, body: payload.body, status, expiresAt: expiresAt(payload) })
  }
  for (const { image, ...s } of sending.value) {
    if (all.value.some((m) => m.payload.ref === s.ref)) continue
    out.push({
      id: s.ref,
      memberId: selfId ?? '',
      mine: true,
      ...s,
      status: 'sending',
      expiresAt: expiresAt(s),
      ...(image && {
        image: { ...image, chatId: props.chatId ?? '', state: 'sending', preview: image.url },
      }),
    })
  }
  return out
})

// Reading what's on screen. Only our own browsers learn about it.
watch(
  () => (isRequest.value ? null : all.value.at(-1)?.payload.ref),
  (latest) => {
    const chatId = props.chatId
    if (chatId && latest && !isRequest.value) {
      run((client) => client.markRead(chatId)).catch(() => undefined)
    }
  },
  { immediate: true }
)

const creating = ref(false)

/**
 * Sends a text, or an image with `text` as its caption, starting the chat
 * first in a draft. It shows at once, while it's sealed and delivered.
 */
async function send(text: string, ttl: Retention, image?: OutgoingImage) {
  const id = newRef()
  failure.value = null
  const sentAt = new Date().toISOString()
  const url =
    image && URL.createObjectURL(new Blob([image.bytes as BlobPart], { type: image.mime }))
  const preview = image && {
    url: url!,
    width: image.width,
    height: image.height,
    bytes: image.bytes.length,
  }
  sending.value = [...sending.value, { ref: id, body: text, sentAt, ttl, image: preview }]
  const chatId = props.chatId
  try {
    if (chatId) {
      await run((client) =>
        image ? client.sendImage(chatId, image, text, id, ttl) : client.send(chatId, text, id, ttl)
      )
      return
    }
    creating.value = true
    const known = new Set(chat.value?.list().map((c) => c.record.chatId))
    try {
      const recipients = draftChips.value.map(recipientOf)
      const created = await run((client) =>
        client.start(recipients, draftName.value, text, {
          retention: ttl,
          chatRetention: draftRetention.value,
          image,
        })
      )
      pendingDraft.value = null
      showChat(created)
    } catch (error) {
      // Saved but not delivered yet: it exists, and goes out by itself.
      const saved = chat.value?.list().find((c) => !known.has(c.record.chatId) && c.messages.length)
      if (!saved) throw error
      pendingDraft.value = null
      showChat(saved.record.chatId)
    }
  } catch (error) {
    // Already saved: it shows as pending and goes out by itself.
    if (unsent.value.has(id)) return
    failure.value = sendFailure(error, Boolean(image))
    if (text) composer.value?.restore(text, ttl)
  } finally {
    creating.value = false
    sending.value = sending.value.filter((s) => s.ref !== id)
    if (url) URL.revokeObjectURL(url)
  }
}

/**
 * Why a send failed, in words. The server answers with short codes
 * ("failed", "full"), which mean nothing to people; the chat client's own
 * errors are already sentences.
 */
function sendFailure(error: unknown, image: boolean) {
  const what = image ? 'image' : 'message'
  if (!navigator.onLine) return `You're offline. Connect and send the ${what} again.`
  if (!(error instanceof ApiError)) {
    const message = (error as Error)?.message
    return message
      ? `Couldn't send the ${what}. ${message}`
      : `Couldn't send the ${what}. Please try again.`
  }
  const { status, body } = error
  switch (body?.error) {
    case 'full':
      return 'Your encrypted storage is full. Delete some images or chats to make room.'
    case 'too_large':
      return 'That image is too large to send. Try a smaller one.'
    case 'too_many_passes':
      return "You've sent a lot today. Please try again tomorrow."
    case 'slow_down':
      return 'Too much at once. Wait a moment, then try again.'
  }
  if (status === 413) return 'That image is too large to send. Try a smaller one.'
  if (status >= 500 || body?.error === 'failed') {
    return `Chatter couldn't send the ${what} just now. Please try again in a moment.`
  }
  return `Couldn't send the ${what}. Please try again.`
}

/** Resizes the image here first, which also strips where it was taken. */
async function sendImage(file: File, caption: string, ttl: Retention) {
  failure.value = null
  let image: OutgoingImage
  try {
    image = await prepareImage(file)
  } catch (error) {
    failure.value = (error as Error).message
    return
  }
  await send(caption, ttl, image)
}

const composer = ref<InstanceType<typeof Composer> | null>(null)
const title = computed(() => (props.chatId ? titleOf(people.value) : 'New chat'))
</script>

<template>
  <Head :title="title" />
  <div class="relative flex min-h-0 flex-1 flex-col">
    <header
      :class="[
        'flex min-h-14 shrink-0 items-center gap-2 border-b border-line bg-card pr-3 pl-4',
        sidebarCollapsed ? 'pl-16' : 'max-[720px]:pl-16',
      ]"
    >
      <RecipientsBar
        :model-value="chips"
        :contacts="contacts"
        :own="own"
        :phone-country="phoneCountry"
        @update:model-value="onChips"
      />
      <button
        v-if="!isRequest"
        type="button"
        :class="iconButton"
        title="Your name in this chat"
        aria-label="Your name in this chat"
        data-testid="open-name"
        @click="((showName = !showName), (showVerify = showRetention = false))"
      >
        <UserPen :size="16" />
      </button>
      <button
        v-if="!isRequest"
        type="button"
        :class="[iconButton, retention && 'text-ink!']"
        :title="`Disappearing messages: ${retentionLabel(retention)}`"
        :aria-label="`Disappearing messages: ${retentionLabel(retention)}`"
        data-testid="open-retention"
        @click="((showRetention = !showRetention), (showName = showVerify = false))"
      >
        <Timer :size="16" />
      </button>
      <button
        v-if="notify"
        type="button"
        :class="iconButton"
        :aria-label="notify === 'on' ? 'Turn off notifications' : 'Turn on notifications'"
        :disabled="savingNotify"
        data-testid="notify-toggle"
        @click="notify === 'on' ? setNotify(false) : (askAgain = !askAgain)"
      >
        <Bell v-if="notify === 'on'" :size="16" />
        <BellOff v-else :size="16" />
      </button>
      <button
        v-if="chatId"
        type="button"
        :class="iconButton"
        title="Verify encryption"
        aria-label="Verify encryption"
        @click="((showVerify = !showVerify), (showName = showRetention = false))"
      >
        <ShieldCheck :size="16" />
      </button>
    </header>

    <NamePanel
      v-if="showName"
      :name="name"
      :account-name="accountName"
      :draft="!chatId"
      :busy="savingName"
      :error="nameError"
      @save="saveName"
      @separate="startDraft(chips, true)"
      @close="showName = false"
    />
    <RetentionPanel
      v-if="showRetention"
      :retention="chatRetention"
      :default-retention="defaultRetention"
      :busy="savingRetention"
      @save="saveRetention"
      @close="showRetention = false"
    />
    <VerifyPanel
      v-if="showVerify && chatId"
      :chat-id="chatId"
      :people="people"
      @close="showVerify = false"
    />

    <RequestPanel
      v-if="isRequest"
      :from="people[0]?.name ?? 'Someone'"
      :others="Math.max(people.length - 1, 0)"
      :busy="answering"
      @accept="answerRequest(true)"
      @decline="answerRequest(false)"
    />
    <MessageList
      v-else-if="chatId || bubbles.length"
      :messages="bubbles.slice(-shown)"
      :can-load-more="bubbles.length > shown"
      :awaiting-join="people.some((p) => !p.wrote) || !chatId"
      @load-more="shown += PAGE"
      @delete="deleteMessage"
    />
    <div v-else class="grid flex-1 place-items-center p-6">
      <div class="max-w-[360px] text-center text-sm text-pretty text-muted">
        <template v-if="chips.length"
          >New chat. Say hello!
          <template v-if="chips.some((c) => c.token.includes('@'))"
            >Anyone who isn't on Chatter yet gets an email invitation.</template
          >
          <template v-if="chips.some((c) => isE164(c.token))"
            >We don't text invitations, so let people you add by phone number know. They'll see your
            message once they join and add that number.</template
          ></template
        >
        <template v-else
          >Who do you want to chat with? Add people by email or phone number above.</template
        >
        <p class="mt-3" data-testid="appear-as">
          You'll appear as <span class="font-medium text-ink">{{ name ?? accountName }}</span>.
          <button type="button" :class="link" @click="((showName = true), (showRetention = false))">
            Change
          </button>
        </p>
      </div>
    </div>

    <NotifyPrompt
      v-if="!isRequest && (notify === 'ask' || (notify === 'off' && askAgain))"
      :busy="savingNotify"
      @choose="setNotify"
    />
    <Composer
      v-if="!isRequest"
      ref="composer"
      :disabled="!chips.length"
      :sending="creating"
      :notice="failure"
      :retention="retention"
      :placeholder="chips.length ? 'Write a message' : 'Add someone above to start'"
      @send="send"
      @send-image="sendImage"
    />
  </div>
</template>
