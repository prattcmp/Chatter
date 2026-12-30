<script setup lang="ts">
/**
 * One open chat, or a draft of a new one (`chatId` null). Remounted for each
 * chat. Editing the "To:" chips opens the existing chat with exactly those
 * people, or a new draft. Nothing is created or sent until the first
 * message, so typing addresses never contacts anyone.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useAppState } from '~/lib/app_state'
import { useTitle } from '~/composables/use_title'
import { Bell, BellOff, ShieldCheck, Timer, UserPen, Users } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { type Photo, type Retention, expiresAt, isGone, newRef } from '@shared/chat/protocol'
import { isE164 } from '@shared/phone'
import { isUsernameAddress } from '@shared/username'
import { addressToPay } from '@shared/venmo'
import Composer from '~/components/chat/composer.vue'
import type { BubbleImage } from '~/components/chat/image_bubble.vue'
import type { BubbleVideo } from '~/components/chat/video_bubble.vue'
import { type DraftTarget, useVideoJobs } from '~/composables/use_video_jobs'
import { type VideoFile, canPrepareVideos } from '~/lib/videos'
import MessageList, { type Bubble } from '~/components/chat/message_list.vue'
import ChatActions, { type ChatAction } from '~/components/chat/chat_actions.vue'
import NamePanel from '~/components/chat/name_panel.vue'
import GroupPanel from '~/components/chat/group_panel.vue'
import RetentionPanel from '~/components/chat/retention_panel.vue'
import RecipientsBar from '~/components/chat/recipients_bar.vue'
import KeyWarningBar from '~/components/chat/key_warning_bar.vue'
import RequestPanel from '~/components/chat/request_panel.vue'
import VerifyPanel from '~/components/chat/verify_panel.vue'
import VenmoPanel, { type Payee } from '~/components/chat/venmo_panel.vue'
import { type ChatClient, type OutgoingImage, threadOf } from '@shared/chat/client'
import { type LinkPreview, type PendingPreview, previewQueue } from '@shared/chat/links'
import { useChat } from '~/composables/use_chat'
import { ApiError } from '~/lib/http'
import { photoUrl, prepareImage } from '~/lib/images'
import {
  type ChatPageProps,
  type Chip,
  chatTitle,
  chipFor,
  handOver,
  pendingDraft,
  present,
  recipientOf,
  retentionLabel,
  showChat,
  sidebarCollapsed,
} from '~/lib/chat'
import { canNotify, enablePushNotifications, showingChat } from '~/lib/native'
import { button, link } from '~/styles'
import { router } from '~/router'

const props = defineProps<{
  chatId: string | null
  phoneCountry: ChatPageProps['phoneCountry']
}>()
const appState = useAppState()
const user = computed(() => appState.user!)
const accountName = computed(() => user.value.fullName ?? 'Someone')
const own = computed(() => {
  const { email, phone, username } = user.value
  const addresses = [email?.toLowerCase(), phone, username ? `@${username}` : null]
  return addresses.filter((a): a is string => !!a)
})
const { chat, version, unsent, run } = useChat()
const videoJobs = useVideoJobs()

const record = computed(
  () => (void version.value, props.chatId ? (chat.value?.record(props.chatId) ?? null) : null)
)
const people = computed(
  () => (void version.value, props.chatId ? (chat.value?.people(props.chatId) ?? []) : [])
)
/** A group's name, photo and roles. Null in a chat of two and in a draft. */
const group = computed(
  () => (void version.value, props.chatId ? (chat.value?.group(props.chatId) ?? null) : null)
)
/** We left, were removed, or the group was deleted: nothing more goes out. */
const over = computed(() => group.value?.over ?? null)

/* --------------------------------- Groups --------------------------------- */

const showGroup = ref(false)
const savingGroup = ref(false)
const groupError = ref<string | null>(null)

async function changeGroup(
  change: (client: ChatClient, chatId: string) => Promise<unknown>,
  done?: () => void
) {
  const chatId = props.chatId!
  groupError.value = null
  savingGroup.value = true
  try {
    await run((client) => change(client, chatId))
    done?.()
  } catch (error) {
    groupError.value = navigator.onLine
      ? ((error as Error)?.message ?? "Couldn't save that. Please try again.")
      : "You're offline. Connect and try again."
  } finally {
    savingGroup.value = false
  }
}

const groupActions = {
  rename: (name: string | null) => changeGroup((client, id) => client.renameGroup(id, name)),
  photo: (photo: Photo | null) => changeGroup((client, id) => client.setGroupPhoto(id, photo)),
  owner: (memberId: string) => changeGroup((client, id) => client.makeOwner(id, memberId)),
  admin: (memberId: string, admin: boolean) =>
    changeGroup((client, id) => client.setAdmin(id, memberId, admin)),
  remove: (memberId: string) => changeGroup((client, id) => client.removeMember(id, memberId)),
  leave: () =>
    changeGroup(
      (client, id) => client.leaveGroup(id),
      () => (showGroup.value = false)
    ),
  delete: () =>
    changeGroup(
      (client, id) => client.deleteGroup(id),
      () => {
        toast.success('Group deleted.')
        showChat(null)
      }
    ),
}

const forgetting = ref(false)

/** Empties a chat we're no longer in from this account. */
async function forget() {
  const chatId = props.chatId!
  forgetting.value = true
  try {
    await run((client) => client.forget(chatId))
    showChat(null)
  } catch {
    toast.error("Couldn't delete the chat. Please try again.")
  } finally {
    forgetting.value = false
  }
}

const overLabel = computed(() => {
  switch (over.value) {
    case 'left':
      return "You left this group. You won't get new messages here."
    case 'removed':
      return "You were removed from this group. You won't get new messages here."
    case 'ended':
      return 'This group was deleted.'
    default:
      return null
  }
})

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

/* ------------------------------- Key warnings ------------------------------ */

const warned = computed(() => people.value.filter((p) => p.keyWarning))
const trusting = ref(false)

async function trustKeys(memberId: string) {
  const chatId = props.chatId!
  trusting.value = true
  try {
    await run((client) => client.acceptKeyChange(chatId, memberId))
  } catch {
    toast.error("Couldn't save that. Please try again.")
  } finally {
    trusting.value = false
  }
}

/* ------------------------------- Recipients ------------------------------- */

const draft = props.chatId ? null : pendingDraft.value
const draftChips = ref<Chip[]>(draft?.chips ?? [])
const chips = computed(() => (props.chatId ? present(people.value).map(chipFor) : draftChips.value))
/** Emails get invitations; a username has an @ too, but only in front. */
const isEmail = (token: string) => token.includes('@') && !isUsernameAddress(token)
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
  moveTo(null)
}

/**
 * Opens another chat (null: a new one), taking along what's in the message
 * box, such as something shared from another app: this page is replaced.
 */
function moveTo(target: string | null) {
  const contents = target === props.chatId ? null : composer.value?.takeContents()
  if (contents) handOver(target, contents)
  showChat(target)
}

function onChips(next: Chip[]) {
  // A draft under another name is always a new chat.
  const existing =
    draftName.value === null && next.length && next.every((c) => c.kind !== 'member')
      ? chat.value?.find(next.map(recipientOf))
      : null
  if (existing) {
    pendingDraft.value = null
    if (existing !== props.chatId) moveTo(existing)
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

async function deleteMessage({ id, memberId }: Bubble, forEveryone: boolean) {
  const chatId = props.chatId
  if (!chatId) return
  try {
    await run((client) => client.deleteMessage(chatId, memberId, id, forEveryone))
  } catch {
    // Already gone here: the rest goes out by itself.
    const message = all.value.find((m) => m.memberId === memberId && m.payload.ref === id)
    if (message && !isGone(message.payload)) {
      toast.error("Couldn't delete that message. Please try again.")
    }
  }
}

/* ------------------------------ Notifications ----------------------------- */

/** Null outside the iOS app, and until this phone is part of the chat. On unless turned off. */
const notify = ref<'on' | 'off' | null>(null)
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

/**
 * Groups start with notifications off. The first time a group opens on a
 * phone that can be notified, it asks once whether to turn them on.
 */
const askNotify = ref(false)

watch(
  [version, chat],
  async () => {
    const client = chat.value
    askNotify.value = Boolean(
      props.chatId && client && canNotify() && (await client.asksAboutNotifications(props.chatId))
    )
  },
  { immediate: true }
)

async function answerNotify(on: boolean) {
  const chatId = props.chatId!
  askNotify.value = false
  if (on) await setNotify(true)
  await run((client) => client.askedAboutNotifications(chatId)).catch(() => undefined)
}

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
  } catch {
    toast.error("Couldn't change notifications. Please try again.")
  } finally {
    savingNotify.value = false
  }
}

/* ---------------------------------- Venmo --------------------------------- */

const showVenmo = ref(false)

/**
 * Who can be paid here, each with the phone number or else the email we
 * typed for them. Where we never typed one, the panel asks for it.
 */
const payees = computed<Payee[]>(() => {
  void version.value
  const client = chat.value
  const chatId = props.chatId
  const typed = (id: string, memberId: string) =>
    addressToPay(client?.typedAddresses(id, memberId) ?? [])
  if (chatId) {
    return present(people.value).map(({ memberId, name: label }) => ({
      id: memberId,
      name: label,
      address: typed(chatId, memberId),
    }))
  }
  return draftChips.value.map(({ kind, token, label }) => {
    if (kind === 'address') return { id: token, name: label, address: addressToPay([token]) }
    const known = client?.contacts().find((c) => c.card === token)?.chatId
    const person = known && client?.people(known).find((p) => p.card === token)
    return { id: token, name: label, address: person ? typed(known, person.memberId) : null }
  })
})

/* --------------------------------- Header --------------------------------- */

/** One panel at a time. */
function toggle(panel: 'group' | 'name' | 'retention' | 'verify' | 'venmo') {
  const panels = {
    group: showGroup,
    name: showName,
    retention: showRetention,
    verify: showVerify,
    venmo: showVenmo,
  }
  const wasOpen = panels[panel].value
  for (const shown of Object.values(panels)) shown.value = false
  panels[panel].value = !wasOpen
}

const actions = computed(() => {
  const list: ChatAction[] = []
  if (group.value && !isRequest.value) {
    list.push({ key: 'group', label: 'Group settings', icon: Users, testId: 'open-group' })
  }
  if (!isRequest.value && !over.value) {
    list.push(
      { key: 'name', label: 'Your name in this chat', icon: UserPen, testId: 'open-name' },
      {
        key: 'retention',
        label: `Disappearing messages: ${retentionLabel(retention.value)}`,
        icon: Timer,
        active: Boolean(retention.value),
        testId: 'open-retention',
      }
    )
  }
  if (notify.value) {
    list.push({
      key: 'notify',
      label: notify.value === 'on' ? 'Turn off notifications' : 'Turn on notifications',
      icon: notify.value === 'on' ? Bell : BellOff,
      disabled: savingNotify.value,
      testId: 'notify-toggle',
    })
  }
  if (props.chatId) {
    list.push({ key: 'verify', label: 'Verify encryption', icon: ShieldCheck })
  }
  return list
})

function onAction(key: string) {
  if (key === 'notify') setNotify(notify.value !== 'on')
  else toggle(key as 'group' | 'name' | 'retention' | 'verify')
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
    preview?: LinkPreview
  }[]
>([])

const all = computed(
  () => (void version.value, props.chatId ? (chat.value?.messages(props.chatId) ?? []) : [])
)

const bubbles = computed<Bubble[]>(() => {
  const labels = new Map(people.value.map((p) => [p.memberId, p.name]))
  const avatars = new Map(
    people.value.map((p) => [p.memberId, (p.avatar && photoUrl(p.avatar)) ?? null])
  )
  const selfId = record.value?.selfId
  const out: Bubble[] = []
  for (const { memberId, payload, imageState } of all.value) {
    const mine = memberId === selfId
    const moderate = !mine && Boolean(group.value?.can(memberId).deleteMessages)
    const base = {
      id: payload.ref,
      memberId,
      mine,
      sentAt: payload.sentAt,
      ttl: payload.ttl,
      moderate,
      avatar: avatars.get(memberId) ?? null,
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
    if (payload.type === 'video') {
      const expiry = expiresAt(payload)
      if (expiry !== null && expiry <= Date.now()) continue
      const noted = imageState === 'blocked' || imageState === 'declined'
      if (isGone(payload) && !noted) continue
      const { width = 16, height = 9, duration = 0, bytes = 0 } = payload.video ?? {}
      const video: BubbleVideo = {
        chatId: payload.chatId,
        state: imageState ?? 'waiting',
        width,
        height,
        duration,
        bytes,
      }
      out.push({ ...base, label, body: payload.body, status, expiresAt: expiry, video })
      continue
    }
    if (payload.type !== 'text' || isGone(payload)) continue
    out.push({
      ...base,
      label,
      body: payload.body,
      status,
      expiresAt: expiresAt(payload),
      preview: payload.preview,
    })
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
  // Ours on their way: shown with their progress until the chat has them.
  for (const job of videoJobs.jobs.values()) {
    // A draft's own video has no chat yet ('').
    if (job.kind !== 'send' || job.chatId !== (props.chatId ?? '')) continue
    if (all.value.some((m) => m.payload.ref === job.ref)) continue
    const { width, height, duration } = job
    out.push({
      id: job.ref,
      memberId: job.memberId,
      mine: true,
      sentAt: job.sentAt,
      body: job.caption,
      status: 'sending',
      ttl: job.ttl,
      expiresAt: expiresAt(job),
      video: { chatId: job.chatId, state: 'sending', width, height, duration, bytes: 0 },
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

// On screen, this chat's new messages are read as they come in: the phone
// sets up no reminders about them (see FollowUps.swift).
const shownThread = computed(() =>
  props.chatId && !isRequest.value ? threadOf(props.chatId) : null
)
let stopShowing = () => {}
watch(
  shownThread,
  (thread) => {
    stopShowing()
    stopShowing = thread ? showingChat(thread) : () => {}
  },
  { immediate: true }
)
onBeforeUnmount(() => stopShowing())

const creating = ref(false)
/** Keeps what's sent here in order while a text waits for its link preview. */
const inOrder = previewQueue()

/**
 * Sends a text, or an image with `text` as its caption, starting the chat
 * first in a draft. It shows at once, while it's sealed and delivered. A
 * text sent before its link preview was ready waits for it (a few seconds
 * at most), so the preview still goes inside the message.
 */
async function send(
  text: string,
  ttl: Retention,
  image?: OutgoingImage,
  pendingPreview?: PendingPreview
) {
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
  const shownPreview = pendingPreview instanceof Promise ? undefined : pendingPreview
  sending.value = [
    ...sending.value,
    { ref: id, body: text, sentAt, ttl, image: preview, preview: shownPreview },
  ]
  const chatId = props.chatId
  // Held from the start, so a second message can't start a second chat.
  if (!chatId) creating.value = true
  try {
    const linkPreview = await inOrder(pendingPreview)
    if (linkPreview !== shownPreview) {
      sending.value = sending.value.map((s) => (s.ref === id ? { ...s, preview: linkPreview } : s))
    }
    if (chatId) {
      await run((client) =>
        image
          ? client.sendImage(chatId, image, text, id, ttl)
          : client.send(chatId, text, id, ttl, linkPreview)
      )
      return
    }
    const known = new Set(chat.value?.list().map((c) => c.record.chatId))
    try {
      const recipients = draftChips.value.map(recipientOf)
      const created = await run((client) =>
        client.start(recipients, draftName.value, text, {
          retention: ttl,
          chatRetention: draftRetention.value,
          image,
          preview: linkPreview,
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
    // The server's disk, not yours: it stops storing anything new while
    // it's nearly full (see StorageGuard).
    case 'storage_full':
      return `Chatter's server is out of space right now, so the ${what} wasn't sent. Please try again later.`
    case 'storage_quota':
      return "You've uploaded a lot from this network today. Please try again tomorrow."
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

/**
 * Re-encodes the video here (which also strips its metadata), then sends
 * it part by part. Its bubble shows how far along it is; the composer is
 * free again at once.
 */
function sendVideo(file: VideoFile, caption: string, ttl: Retention) {
  failure.value = null
  if (!canPrepareVideos()) {
    failure.value = "This browser can't prepare videos. Try another browser."
    return
  }
  if (props.chatId) return videoJobs.send(props.chatId, file, caption, ttl)
  // A draft: the chat starts once the video is ready, then opens (if this
  // draft is still on screen).
  const target: DraftTarget = {
    recipients: draftChips.value.map(recipientOf),
    name: draftName.value,
    chatRetention: draftRetention.value,
    onStarted: (chatId) => {
      if (!onDraft) return
      pendingDraft.value = null
      showChat(chatId)
    },
  }
  videoJobs.send(target, file, caption, ttl)
}
let onDraft = !props.chatId
onBeforeUnmount(() => (onDraft = false))

const composer = ref<InstanceType<typeof Composer> | null>(null)

/**
 * Leaving for another tab or Settings: keeps what's in the message box, and
 * who a new chat is for, until you're back. In memory only, like the rest of
 * a chat; signing out drops it (see use_chat.ts).
 */
onBeforeUnmount(() => {
  if (!chat.value || router.currentRoute.value.path === '/chats') return
  if (!props.chatId && draftChips.value.length) {
    pendingDraft.value = { chips: draftChips.value, chooseName: showName.value }
  }
  const contents = composer.value?.takeContents()
  if (contents) handOver(props.chatId, contents)
})
const title = computed(() =>
  props.chatId ? chatTitle(people.value, group.value?.name) : 'New chat'
)
useTitle(title)
</script>

<template>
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
      <ChatActions :actions="actions" @choose="onAction" />
    </header>

    <GroupPanel
      v-if="showGroup && group"
      :group="group"
      :people="people"
      :self-name="name ?? accountName"
      :busy="savingGroup"
      :error="groupError"
      @rename="groupActions.rename"
      @photo="groupActions.photo"
      @owner="groupActions.owner"
      @admin="groupActions.admin"
      @remove="groupActions.remove"
      @leave="groupActions.leave"
      @delete="groupActions.delete"
      @close="showGroup = false"
    />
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

    <KeyWarningBar
      v-if="chatId && warned.length && !isRequest"
      :people="warned"
      :busy="trusting"
      @verify="((showVerify = true), (showName = false), (showRetention = false))"
      @accept="trustKeys"
    />

    <div
      v-if="askNotify && !isRequest"
      class="flex flex-wrap items-center gap-2 border-b border-line bg-card px-4 py-2.5 text-px-13"
      data-testid="notify-ask"
    >
      <Bell :size="14" class="shrink-0 text-muted" />
      <span class="min-w-0 flex-1 text-pretty">
        Notifications for groups start off. Turn them on for this group?
      </span>
      <button
        type="button"
        :class="button({ size: 'sm' })"
        :disabled="savingNotify"
        data-testid="notify-ask-on"
        @click="answerNotify(true)"
      >
        Turn on
      </button>
      <button
        type="button"
        :class="button({ variant: 'ghost', size: 'sm' })"
        data-testid="notify-ask-off"
        @click="answerNotify(false)"
      >
        Not now
      </button>
    </div>

    <RequestPanel
      v-if="isRequest"
      :from="people[0]?.name ?? 'Someone'"
      :others="Math.max(people.length - 1, 0)"
      :busy="answering"
      :keys-changed="Boolean(people[0]?.keyWarning)"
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
          <template v-if="chips.some((c) => isEmail(c.token))"
            >Anyone who isn't on Chatter yet gets an email invitation.</template
          >
          <template v-if="chips.some((c) => isE164(c.token))"
            >We don't text invitations, so let people you add by phone number know. They'll see your
            message once they join and add that number.</template
          >
          <template v-if="chips.some((c) => isUsernameAddress(c.token))"
            >Check the spelling of usernames: we never say whether one belongs to anyone. If nobody
            has it yet, whoever takes it in the next 30 days gets your message.</template
          ></template
        >
        <template v-else
          >Who do you want to chat with? Add people by email, phone number or @username
          above.</template
        >
        <p class="mt-3" data-testid="appear-as">
          You'll appear as <span class="font-medium text-ink">{{ name ?? accountName }}</span>.
          <button type="button" :class="link" @click="((showName = true), (showRetention = false))">
            Change
          </button>
        </p>
      </div>
    </div>

    <div
      v-if="overLabel"
      class="flex flex-wrap items-center justify-center gap-3 border-t border-line bg-card px-4 py-3 text-px-13 text-muted"
      data-testid="group-over"
    >
      <span class="text-pretty">{{ overLabel }}</span>
      <button
        type="button"
        :class="[button({ variant: 'secondary', size: 'sm' }), 'text-danger!']"
        :disabled="forgetting"
        data-testid="forget-chat"
        @click="forget"
      >
        Delete chat
      </button>
    </div>
    <!-- Above it the Venmo panel, which phones place in the chat instead. -->
    <div v-else-if="!isRequest" class="shrink-0 min-[721px]:relative">
      <!-- Starts over when who's in the chat changes, so nobody else gets paid. -->
      <VenmoPanel
        v-if="showVenmo && payees.length"
        :key="payees.map((p) => p.id).join()"
        :payees="payees"
        @close="showVenmo = false"
      />
      <Composer
        ref="composer"
        :chat-id="chatId"
        :disabled="!chips.length"
        :sending="creating"
        :notice="failure"
        :retention="retention"
        :placeholder="chips.length ? 'Write a message' : 'Add someone above to start'"
        @send="(text, ttl, pendingPreview) => send(text, ttl, undefined, pendingPreview)"
        @send-image="sendImage"
        @send-video="sendVideo"
        @pay="toggle('venmo')"
      />
    </div>
  </div>
</template>
