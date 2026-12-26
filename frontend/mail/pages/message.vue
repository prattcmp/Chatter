<script setup lang="ts">
/**
 * Reading a message: in the main window's pane, or in a window of its own
 * (/mail/window/messages/:id). The same page in both places; its toolbar offers
 * to move it to the other one.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import {
  Archive,
  ArrowLeft,
  Ban,
  Bell,
  BellOff,
  CalendarClock,
  Clock,
  Download,
  Ellipsis,
  FileDown,
  Printer,
  Forward,
  Inbox,
  Mail,
  MailOpen,
  PanelTop,
  Paperclip,
  Pencil,
  Reply,
  ReplyAll,
  ShieldAlert,
  SquareArrowOutUpRight,
  CalendarDays,
  CalendarPlus,
  Flag,
  Folder as FolderIcon,
  FolderInput,
  Plus,
  Tag,
  Trash2,
  Undo2,
  X,
} from '@lucide/vue'
import { displayName, formatAddressList } from '@shared/mail/addresses'
import {
  downloadAttachment,
  downloadMessageFile,
  mail,
  messageFile,
  type FullMessage,
} from '~/mail/lib/mail'
import { OfflineError } from '~/mail/lib/http'
import { readyMessage } from '~/mail/lib/ready_mail'
import { fileSize, fullDate, initialsOf, listDate } from '~/mail/lib/format'
import {
  announceChange,
  mainPaths,
  moveToMainWindow,
  openSeparateWindow,
  windowKeys,
  windowPaths,
} from '~/mail/lib/windows'
import { canOpenWindows } from '~/mail/lib/platform'
import { listWith } from '~/mail/lib/app_state'
import { dropListed, loadCounts, patchListed } from '~/mail/lib/mailbox_store'
import { useOpen } from '~/mail/composables/use_open'
import { onKeys } from '~/mail/composables/use_shortcuts'
import MessageBody from '~/mail/components/message_body.vue'
import DropdownMenu from '~/mail/components/dropdown_menu.vue'
import WhenMenu from '~/mail/components/when_menu.vue'
import { trustedSenders } from '~/mail/lib/mail'
import { FLAG_COLORS, FLAG_HEX, FLAG_NAMES, type FlagColor } from '@shared/mail/flags'
import { ask } from '~/mail/lib/ask'
import { createLabel, labelById, labelState, loadLabels } from '~/mail/lib/labels_store'
import {
  createCustomFolder,
  customFolderById,
  folderState,
  loadCustomFolders,
} from '~/mail/lib/folders_store'
import { printMessage } from '~/mail/lib/print'
import { whenLabel } from '~/mail/lib/when'
import { platform } from '~/mail/lib/platform'
import { button, iconButton, menuItem } from '~/styles'

const route = useRoute()
const router = useRouter()
const { reply, inWindow, openDraft, openMessage } = useOpen()

const id = Number(route.params.id)
const message = ref<FullMessage | null>(null)

/**
 * In a narrow pane or window (a phone, or the desktop app's list beside
 * the message) the toolbar keeps the everyday buttons and puts the rest
 * (reply all, forward, junk, unread, mute) in its More menu, so nothing is
 * cut off.
 */
const toolbar = ref<HTMLElement | null>(null)
const toolbarWidth = ref(0)
const compact = computed(() => toolbarWidth.value > 0 && toolbarWidth.value < 660)
let toolbarObserver: ResizeObserver | null = null
onMounted(() => {
  if (!toolbar.value || typeof ResizeObserver === 'undefined') return
  toolbarObserver = new ResizeObserver(([entry]) => {
    toolbarWidth.value = entry.contentRect.width
  })
  toolbarObserver.observe(toolbar.value)
})
onBeforeUnmount(() => toolbarObserver?.disconnect())
const failed = ref('')
const busy = ref(false)

onMounted(async () => {
  // On the iPhone, it may have come before the app opened.
  message.value = readyMessage(id)
  try {
    const loaded = await mail.show(id)
    // The same object: something done to it meanwhile still finds it.
    if (message.value) Object.assign(message.value, loaded)
    else message.value = loaded
    showingImages.value = loaded.imagesShown
    document.title = loaded.subject || 'Email'
    // Opening it marked it read.
    patchListed(loaded)
    void loadCounts()
    if (inWindow()) announceChange()
  } catch (error) {
    // With no connection, what came before is still there to read.
    if (message.value && error instanceof OfflineError) return
    failed.value = (error as Error).message
  }
})

const folder = computed(() => message.value?.folder ?? (route.params.folder as string) ?? 'inbox')

/** Received mail (what can be snoozed, muted and blocked). */
const received = computed(() =>
  ['inbox', 'archive', 'junk', 'snoozed', 'custom'].includes(message.value?.folder ?? '')
)

/** After it leaves this folder: the pane goes back to the list; a window closes. */
function done() {
  announceChange()
  if (inWindow()) window.close()
  else void router.push(`/mail/${route.params.folder}`)
}

async function act(action: () => Promise<unknown>, after: 'stay' | 'leave', notice?: string) {
  if (busy.value) return
  busy.value = true
  try {
    await action()
    void loadCounts()
    if (notice) toast.success(notice)
    if (after === 'leave') done()
    else announceChange()
  } catch (error) {
    toast.error((error as Error).message)
  } finally {
    busy.value = false
  }
}

function moveTo(target: 'inbox' | 'archive' | 'junk') {
  const names = { inbox: 'Inbox', archive: 'Archive', junk: 'Junk' }
  return act(
    async () => {
      const summary = await mail.update(id, { folder: target })
      patchListed(summary)
    },
    'leave',
    `Moved to ${names[target]}.`
  )
}

/** Into one of your own folders (a new one, when `folderId` is null). */
async function moveToCustom(folderId: number | null, close: () => void) {
  close()
  let target = folderId ? customFolderById(folderId) : null
  if (!folderId) {
    const name = await ask('New folder', { label: 'Folder name', action: 'Add' })
    if (!name) return
    try {
      target = await createCustomFolder(name.slice(0, 200))
    } catch (error) {
      toast.error((error as Error).message)
      return
    }
  }
  if (!target) return
  const chosen = target
  return act(
    async () => {
      const summary = await mail.update(id, { folder: 'custom', customFolderId: chosen.id })
      patchListed(summary)
      void loadCustomFolders()
    },
    'leave',
    `Moved to ${chosen.name}.`
  )
}

/* ---------------------------------- Invites --------------------------------- */

const answering = ref(false)

async function rsvp(response: 'accepted' | 'tentative' | 'declined') {
  const invite = message.value?.invite
  if (!invite || answering.value) return
  answering.value = true
  try {
    await mail.rsvp(id, response, message.value?.mailAccountId)
    invite.response = response
    toast.success(
      { accepted: 'Accepted.', tentative: 'Answered maybe.', declined: 'Declined.' }[response],
      { description: `${invite.organizer?.name || invite.organizer?.address} has been told.` }
    )
  } catch (error) {
    toast.error((error as Error).message)
  } finally {
    answering.value = false
  }
}

function inviteWhen(invite: NonNullable<FullMessage['invite']>) {
  if (!invite.start) return ''
  const start = new Date(invite.start)
  const zone = invite.unknownZone ? { timeZone: 'UTC' } : {}
  if (invite.allDay) {
    return start.toLocaleDateString([], {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    })
  }
  const day = start.toLocaleDateString([], {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    ...zone,
  })
  const time = (date: Date) =>
    date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', ...zone })
  const end = invite.end ? new Date(invite.end) : null
  const range = end ? `${time(start)} – ${time(end)}` : time(start)
  return `${day}, ${range}${invite.unknownZone ? ` (${invite.unknownZone})` : ''}`
}

async function addToCalendar() {
  try {
    const file = await messageFile(id, 'invite.ics', message.value?.attachments)
    const { addInvite } = await import('~/calendar/lib/invites')
    await addInvite(await file.text())
  } catch (error) {
    toast.error((error as Error).message)
  }
}

function remove() {
  const forGood = message.value?.folder === 'trash'
  if (forGood && !confirm('Delete this message for good?')) return
  return act(
    async () => {
      await mail.remove(id)
      dropListed(id)
    },
    'leave',
    forGood ? 'Deleted for good.' : 'Moved to Trash.'
  )
}

function restore() {
  return act(
    async () => {
      await mail.restore(id)
      dropListed(id)
    },
    'leave',
    'Restored.'
  )
}

/** Flags it (in a color) or takes the flag off. */
function setFlag(color: FlagColor | null) {
  const current = message.value!
  return act(async () => {
    const summary = await mail.update(id, { flagColor: color })
    current.isStarred = summary.isStarred
    current.flagColor = summary.flagColor
    patchListed(summary)
  }, 'stay')
}

function toggleFlag() {
  const current = message.value!
  return setFlag(current.isStarred ? null : (current.flagColor ?? 'red'))
}

/* ---------------------------------- Labels --------------------------------- */

async function setLabels(labelIds: number[]) {
  const current = message.value!
  try {
    const summary = await mail.setLabels(id, labelIds)
    current.labelIds = summary.labelIds
    patchListed(summary)
    announceChange()
    void loadLabels()
  } catch (error) {
    toast.error((error as Error).message)
  }
}

function toggleLabel(labelId: number, close?: () => void) {
  close?.()
  const ids = message.value!.labelIds
  void setLabels(ids.includes(labelId) ? ids.filter((x) => x !== labelId) : [...ids, labelId])
}

async function addNewLabel(close: () => void) {
  close()
  const name = await ask('New label', { label: 'Label name', action: 'Add' })
  if (!name) return
  try {
    const label = await createLabel(name.slice(0, 60))
    await setLabels([...message.value!.labelIds, label.id])
  } catch (error) {
    toast.error((error as Error).message)
  }
}

onMounted(() => {
  if (!labelState.loaded) void loadLabels()
  if (!folderState.loaded) void loadCustomFolders()
})

function markUnread() {
  return act(async () => {
    const summary = await mail.update(id, { isRead: false })
    patchListed(summary)
  }, 'leave')
}

/* ------------------------- Snooze, mute, block, … ------------------------- */

const snoozeMenu = ref<InstanceType<typeof WhenMenu> | null>(null)

function snooze(until: Date) {
  return act(
    async () => {
      const summary = await mail.snooze(id, until)
      patchListed(summary)
    },
    'leave',
    `Snoozed until ${whenLabel(until)}.`
  )
}

function unsnooze() {
  return act(
    async () => {
      const summary = await mail.unsnooze(id)
      patchListed(summary)
    },
    'leave',
    'Moved to Inbox.'
  )
}

function toggleMute() {
  const current = message.value!
  const muted = !current.isMuted
  return act(
    async () => {
      const summary = await mail.mute(id, muted)
      current.isMuted = summary.isMuted
      current.folder = summary.folder
      patchListed(summary)
    },
    muted && /^(inbox$|account-)/.test(String(route.params.folder)) ? 'leave' : 'stay',
    muted ? 'Conversation muted. New replies will skip your Inbox.' : 'Conversation unmuted.'
  )
}

function block() {
  const address = message.value?.from?.address
  if (!address) return
  if (
    !confirm(
      `Block ${address}? Their mail will go to Junk. You can unblock them in Settings → Rules.`
    )
  )
    return
  return act(
    async () => {
      const result = await mail.block(id, address)
      if (result.message) patchListed(result.message)
    },
    message.value?.folder === 'junk' ? 'stay' : 'leave',
    `Blocked ${address}.`
  )
}

const unsubscribing = ref(false)
async function unsubscribe() {
  const option = message.value?.unsubscribe
  if (!option || unsubscribing.value) return
  if (option.method === 'web') {
    // The list only offers a page: it opens in the browser.
    window.open(option.target, '_blank', 'noopener,noreferrer')
    return
  }
  const askFirst =
    option.method === 'one-click'
      ? `Unsubscribe from this mailing list? Chatter will ask ${option.target} to stop sending you mail.`
      : `Unsubscribe from this mailing list? Chatter will send an email to ${option.target} asking to stop.`
  if (!confirm(askFirst)) return
  unsubscribing.value = true
  try {
    await mail.unsubscribe(id, message.value?.mailAccountId)
    unsubscribed.value = true
    toast.success('Unsubscribed. It can take the sender a few days to stop.')
    announceChange()
  } catch (error) {
    toast.error((error as Error).message)
  } finally {
    unsubscribing.value = false
  }
}
const unsubscribed = ref(false)

async function cancelScheduled(edit: boolean) {
  try {
    await mail.cancelSend(id)
    dropListed(id)
    void loadCounts()
    announceChange()
    if (edit) await openDraft(id, inWindow() ? undefined : 'main')
    else {
      toast.success('Moved back to Drafts.')
      done()
    }
  } catch (error) {
    toast.error((error as Error).message)
  }
}

/** Its owner has looked whether it went. If it didn't, it's a draft again. */
async function settle(went: boolean) {
  try {
    await mail.settleSent(id, went)
    dropListed(id)
    void loadCounts()
    announceChange()
    if (went) {
      toast.success('Moved to Sent.')
      done()
    } else await openDraft(id, inWindow() ? undefined : 'main')
  } catch (error) {
    toast.error((error as Error).message)
  }
}

/* --------------------------- Pictures from elsewhere --------------------------- */

const showingImages = ref(false)
const loadingImages = ref(false)

async function showImages(always: boolean) {
  const current = message.value
  if (!current || loadingImages.value) return
  loadingImages.value = true
  try {
    if (always && current.from?.address) await trustedSenders.add(current.from.address)
    const loaded = await mail.show(id, { images: true })
    message.value = loaded
    showingImages.value = true
  } catch (error) {
    toast.error((error as Error).message)
  } finally {
    loadingImages.value = false
  }
}

async function stopTrusting() {
  const current = message.value
  if (!current?.from?.address) return
  try {
    await trustedSenders.remove(current.from.address)
    message.value = await mail.show(id)
    showingImages.value = false
  } catch (error) {
    toast.error((error as Error).message)
  }
}

/* ------------------------------ Print, download ----------------------------- */

const canPrint = platform !== 'phone'

function print(close?: () => void) {
  close?.()
  if (message.value) printMessage(message.value)
}

async function downloadEml(close: () => void) {
  close()
  const name = (message.value?.subject || 'message').replace(/[\\/:*?"<>|]+/g, ' ').trim()
  try {
    await downloadMessageFile(
      id,
      'eml',
      `${name.slice(0, 80) || 'message'}.eml`,
      message.value?.mailAccountId
    )
  } catch (error) {
    toast.error((error as Error).message)
  }
}

async function editAsNew() {
  try {
    const draft = await mail.editAsNew(id)
    announceChange()
    await openDraft(draft.id)
  } catch (error) {
    toast.error((error as Error).message)
  }
}

/* ------------------------ The other place it can open ----------------------- */

async function openInWindow() {
  const opened = await openSeparateWindow(windowPaths.message(id), windowKeys.message(id))
  if (!opened) return toast.error('Your browser blocked the new window.')
  void router.push(`/mail/${route.params.folder}`)
}

function openInMain() {
  void moveToMainWindow(
    mainPaths.message(message.value ? listWith(message.value) : folder.value, id)
  )
}

async function save(fileId: number, filename: string) {
  try {
    await downloadAttachment(fileId, filename)
  } catch (error) {
    toast.error((error as Error).message)
  }
}

const sender = computed(() => message.value?.from ?? null)

function closeWindow() {
  window.close()
}

/** The rest of this conversation, oldest first. */
const others = computed(() => (message.value?.thread ?? []).filter((m) => m.id !== id))

onKeys({
  'r': () => message.value && reply(id, 'reply'),
  'a': () => message.value && reply(id, 'replyAll'),
  'f': () => message.value && reply(id, 'forward'),
  'e': () =>
    message.value &&
    (message.value.folder === 'inbox' || message.value.folder === 'junk') &&
    moveTo('archive'),
  '#': () => message.value && remove(),
  's': () => message.value && toggleFlag(),
  'u': () => message.value && markUnread(),
  'b': () => message.value && received.value && snoozeMenu.value?.toggle(),
  'm': () => message.value && received.value && toggleMute(),
  'Escape': () => {
    if (inWindow()) window.close()
    else void router.push(`/mail/${route.params.folder}`)
  },
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col" data-testid="message-view">
    <div
      ref="toolbar"
      class="flex h-14 shrink-0 items-center overflow-x-auto border-b border-line bg-card px-3 [scrollbar-width:none] *:shrink-0"
      :class="compact ? 'gap-1' : 'gap-1.5'"
    >
      <RouterLink
        v-if="!inWindow()"
        :to="`/mail/${route.params.folder}`"
        :class="[iconButton, 'min-[721px]:hidden']"
        aria-label="Back to the list"
        title="Back"
      >
        <ArrowLeft :size="16" />
      </RouterLink>
      <template v-if="message">
        <button
          type="button"
          :class="iconButton"
          title="Reply"
          aria-label="Reply"
          data-testid="reply"
          @click="reply(id, 'reply')"
        >
          <Reply :size="16" />
        </button>
        <button
          v-if="!compact"
          type="button"
          :class="iconButton"
          title="Reply all"
          aria-label="Reply all"
          @click="reply(id, 'replyAll')"
        >
          <ReplyAll :size="16" />
        </button>
        <template v-if="!compact">
          <button
            type="button"
            :class="iconButton"
            title="Forward"
            aria-label="Forward"
            data-testid="forward"
            @click="reply(id, 'forward')"
          >
            <Forward :size="16" />
          </button>
          <span class="mx-1 h-5 w-px shrink-0 bg-line" aria-hidden="true" />
        </template>
        <button
          v-if="
            message.folder === 'inbox' || message.folder === 'junk' || message.folder === 'custom'
          "
          type="button"
          :class="iconButton"
          title="Archive"
          aria-label="Archive"
          data-testid="archive"
          @click="moveTo('archive')"
        >
          <Archive :size="16" />
        </button>
        <button
          v-if="message.folder === 'archive' || message.folder === 'junk'"
          type="button"
          :class="iconButton"
          :title="message.folder === 'junk' ? 'Not junk: move to Inbox' : 'Move to Inbox'"
          aria-label="Move to Inbox"
          @click="moveTo('inbox')"
        >
          <Inbox :size="16" />
        </button>
        <button
          v-if="!compact && (message.folder === 'inbox' || message.folder === 'archive')"
          type="button"
          :class="iconButton"
          title="Move to Junk"
          aria-label="Move to Junk"
          @click="moveTo('junk')"
        >
          <ShieldAlert :size="16" />
        </button>
        <WhenMenu
          v-if="received"
          ref="snoozeMenu"
          purpose="snooze"
          label="Snooze until"
          :button-class="iconButton"
          testid="snooze"
          @pick="snooze"
        >
          <Clock :size="16" />
        </WhenMenu>
        <button
          v-if="message.folder === 'snoozed'"
          type="button"
          :class="iconButton"
          title="Move to Inbox now"
          aria-label="Move to Inbox now"
          data-testid="unsnooze"
          @click="unsnooze"
        >
          <Inbox :size="16" />
        </button>
        <button
          v-if="message.folder === 'trash'"
          type="button"
          :class="iconButton"
          title="Restore"
          aria-label="Restore"
          @click="restore"
        >
          <Undo2 :size="16" />
        </button>
        <button
          type="button"
          :class="iconButton"
          :title="message.folder === 'trash' ? 'Delete for good' : 'Delete'"
          aria-label="Delete"
          data-testid="delete"
          @click="remove"
        >
          <Trash2 :size="16" />
        </button>
        <DropdownMenu
          :label="message.isStarred ? 'Flagged' : 'Flag'"
          :button-class="iconButton"
          testid="flag"
        >
          <template #trigger>
            <Flag
              :size="16"
              :style="
                message.isStarred
                  ? {
                      color: FLAG_HEX[message.flagColor ?? 'red'],
                      fill: FLAG_HEX[message.flagColor ?? 'red'],
                    }
                  : undefined
              "
            />
          </template>
          <template #default="{ close }">
            <button
              v-for="color in FLAG_COLORS"
              :key="color"
              type="button"
              role="menuitemradio"
              :aria-checked="message.isStarred && message.flagColor === color"
              :class="menuItem"
              :data-testid="`flag-${color}`"
              @click="(close(), setFlag(color))"
            >
              <Flag :size="14" :style="{ color: FLAG_HEX[color], fill: FLAG_HEX[color] }" />
              <span class="flex-1">{{ FLAG_NAMES[color] }}</span>
              <span
                v-if="message.isStarred && message.flagColor === color"
                class="text-px-12 text-muted"
                >✓</span
              >
            </button>
            <button
              v-if="message.isStarred"
              type="button"
              role="menuitem"
              :class="menuItem"
              data-testid="flag-remove"
              @click="(close(), setFlag(null))"
            >
              <Flag :size="14" class="text-muted" /> Remove flag
            </button>
          </template>
        </DropdownMenu>
        <DropdownMenu
          v-if="received"
          label="Move to a folder"
          :button-class="iconButton"
          testid="move-to"
        >
          <template #trigger><FolderInput :size="16" /></template>
          <template #default="{ close }">
            <p class="px-3 pt-1.5 pb-1 text-px-12 font-semibold text-muted">Move to</p>
            <button
              v-for="custom in folderState.list.filter(
                (f) => !(message?.folder === 'custom' && message?.customFolderId === f.id)
              )"
              :key="custom.id"
              type="button"
              role="menuitem"
              :class="menuItem"
              data-testid="move-to-folder"
              @click="moveToCustom(custom.id, close)"
            >
              <FolderIcon :size="14" class="text-muted" />
              <span class="truncate">{{ custom.name }}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              :class="menuItem"
              data-testid="move-to-new-folder"
              @click="moveToCustom(null, close)"
            >
              <Plus :size="14" class="text-muted" /> New folder…
            </button>
          </template>
        </DropdownMenu>
        <DropdownMenu label="Labels" :button-class="iconButton" testid="labels">
          <template #trigger><Tag :size="16" /></template>
          <template #default="{ close }">
            <p class="px-3 pt-1.5 pb-1 text-px-12 font-semibold text-muted">Labels</p>
            <button
              v-for="label in labelState.list"
              :key="label.id"
              type="button"
              role="menuitemcheckbox"
              :aria-checked="message.labelIds.includes(label.id)"
              :class="menuItem"
              data-testid="label-option"
              @click="toggleLabel(label.id, close)"
            >
              <span class="size-2.5 rounded-full" :style="{ background: FLAG_HEX[label.color] }" />
              <span class="flex-1 truncate">{{ label.name }}</span>
              <span v-if="message.labelIds.includes(label.id)" class="text-px-12 text-muted"
                >✓</span
              >
            </button>
            <button
              type="button"
              role="menuitem"
              :class="menuItem"
              data-testid="label-new"
              @click="addNewLabel(close)"
            >
              <Plus :size="14" class="text-muted" /> New label…
            </button>
          </template>
        </DropdownMenu>
        <button
          v-if="!compact"
          type="button"
          :class="iconButton"
          title="Mark as unread"
          aria-label="Mark as unread"
          @click="markUnread"
        >
          <MailOpen :size="16" />
        </button>
        <button
          v-if="received && !compact"
          type="button"
          :class="iconButton"
          :title="message.isMuted ? 'Unmute conversation' : 'Mute conversation'"
          :aria-label="message.isMuted ? 'Unmute conversation' : 'Mute conversation'"
          :aria-pressed="message.isMuted"
          data-testid="mute"
          @click="toggleMute"
        >
          <Bell v-if="message.isMuted" :size="16" />
          <BellOff v-else :size="16" />
        </button>
        <button
          v-if="message.folder === 'sent' && !compact"
          type="button"
          :class="iconButton"
          title="Edit as new message"
          aria-label="Edit as new message"
          @click="editAsNew"
        >
          <Pencil :size="16" />
        </button>
        <DropdownMenu label="More" :button-class="iconButton" testid="more" align="end">
          <template #trigger><Ellipsis :size="16" /></template>
          <template #default="{ close }">
            <template v-if="compact">
              <button
                type="button"
                role="menuitem"
                :class="menuItem"
                @click="(close(), reply(id, 'replyAll'))"
              >
                <ReplyAll :size="15" class="text-muted" /> Reply all
              </button>
              <button
                type="button"
                role="menuitem"
                :class="menuItem"
                @click="(close(), reply(id, 'forward'))"
              >
                <Forward :size="15" class="text-muted" /> Forward
              </button>
              <button
                v-if="message.folder === 'inbox' || message.folder === 'archive'"
                type="button"
                role="menuitem"
                :class="menuItem"
                @click="(close(), moveTo('junk'))"
              >
                <ShieldAlert :size="15" class="text-muted" /> Move to Junk
              </button>
              <button
                type="button"
                role="menuitem"
                :class="menuItem"
                @click="(close(), markUnread())"
              >
                <MailOpen :size="15" class="text-muted" /> Mark as unread
              </button>
              <button
                v-if="received"
                type="button"
                role="menuitem"
                :class="menuItem"
                @click="(close(), toggleMute())"
              >
                <Bell v-if="message.isMuted" :size="15" class="text-muted" />
                <BellOff v-else :size="15" class="text-muted" />
                {{ message.isMuted ? 'Unmute conversation' : 'Mute conversation' }}
              </button>
              <button
                v-if="message.folder === 'sent'"
                type="button"
                role="menuitem"
                :class="menuItem"
                @click="(close(), editAsNew())"
              >
                <Pencil :size="15" class="text-muted" /> Edit as new message
              </button>
              <div class="my-1 h-px bg-line" role="separator" />
            </template>
            <button
              v-if="canPrint"
              type="button"
              role="menuitem"
              :class="menuItem"
              data-testid="print"
              @click="print(close)"
            >
              <Printer :size="15" class="text-muted" /> Print
            </button>
            <button
              type="button"
              role="menuitem"
              :class="menuItem"
              data-testid="download-eml"
              @click="downloadEml(close)"
            >
              <FileDown :size="15" class="text-muted" /> Download as .eml
            </button>
            <button
              v-if="received && message.from?.address"
              type="button"
              role="menuitem"
              :class="menuItem"
              data-testid="block"
              @click="(close(), block())"
            >
              <Ban :size="15" class="text-muted" />
              <span class="truncate">Block {{ message.from.name || message.from.address }}</span>
            </button>
          </template>
        </DropdownMenu>
      </template>
      <span class="flex-1" />
      <button
        v-if="!inWindow() && canOpenWindows()"
        type="button"
        :class="[iconButton, 'max-[720px]:hidden']"
        title="Open in a new window"
        aria-label="Open in a new window"
        data-testid="open-in-window"
        @click="openInWindow"
      >
        <SquareArrowOutUpRight :size="16" />
      </button>
      <template v-if="inWindow()">
        <button
          type="button"
          :class="iconButton"
          title="Open in the main window"
          aria-label="Open in the main window"
          data-testid="open-in-main"
          @click="openInMain"
        >
          <PanelTop :size="16" />
        </button>
        <button
          type="button"
          :class="iconButton"
          title="Close"
          aria-label="Close window"
          @click="closeWindow"
        >
          <X :size="16" />
        </button>
      </template>
    </div>

    <div v-if="failed" class="grid flex-1 place-items-center p-6 text-center text-sm text-muted">
      <div>
        <Mail :size="24" class="mx-auto mb-2 text-subtle" />
        {{ failed }}
      </div>
    </div>
    <div v-else-if="!message" class="grid flex-1 place-items-center text-sm text-muted">
      Loading…
    </div>
    <article v-else class="min-h-0 flex-1 overflow-y-auto px-4 py-5 min-[721px]:px-8">
      <h1
        class="text-xl font-bold tracking-[-0.01em] text-pretty break-words"
        data-testid="message-subject"
      >
        {{ message.subject || '(No subject)' }}
      </h1>
      <ul v-if="message.labelIds.length" class="mt-2 flex flex-wrap gap-1.5" aria-label="Labels">
        <template v-for="labelId in message.labelIds" :key="labelId">
          <li
            v-if="labelById(labelId)"
            class="flex items-center gap-1.5 rounded-full border border-line-2 bg-card py-0.5 pr-1 pl-2.5 text-px-12.5"
            data-testid="message-label"
          >
            <span
              class="size-2 rounded-full"
              :style="{ background: FLAG_HEX[labelById(labelId)!.color] }"
            />
            {{ labelById(labelId)!.name }}
            <button
              type="button"
              class="grid size-5 cursor-pointer place-items-center rounded-full text-muted hover:text-ink"
              :aria-label="`Remove the label ${labelById(labelId)!.name}`"
              @click="toggleLabel(labelId)"
            >
              <X :size="11" />
            </button>
          </li>
        </template>
      </ul>
      <div class="mt-4 flex items-start gap-3">
        <span
          class="grid size-9 shrink-0 place-items-center rounded-full bg-[color-mix(in_oklab,var(--brand)_18%,var(--card))] text-px-12 font-semibold text-ink-2"
          aria-hidden="true"
        >
          {{ initialsOf(displayName(sender) || '?') }}
        </span>
        <div class="min-w-0 flex-1 text-px-13.5">
          <div class="flex flex-wrap items-baseline justify-between gap-x-3">
            <span class="font-semibold text-ink">
              {{ sender?.name || sender?.address || 'Unknown sender' }}
              <span v-if="sender?.name" class="font-normal text-muted"
                >&lt;{{ sender.address }}&gt;</span
              >
            </span>
            <time class="text-px-12.5 text-subtle" :datetime="message.date">{{
              fullDate(message.date)
            }}</time>
          </div>
          <div v-if="message.to.length" class="break-words text-muted">
            To: {{ formatAddressList(message.to) }}
          </div>
          <div v-if="message.cc.length" class="break-words text-muted">
            Cc: {{ formatAddressList(message.cc) }}
          </div>
          <div v-if="message.bcc.length" class="break-words text-muted">
            Bcc: {{ formatAddressList(message.bcc) }}
          </div>
          <div
            v-if="message.account || message.filteredBy"
            class="mt-1 text-px-12.5 text-subtle"
            data-testid="message-origin"
          >
            <span v-if="message.account">Via {{ message.account.label }}</span>
            <span v-if="message.account && message.filteredBy"> · </span>
            <RouterLink
              v-if="message.filteredBy"
              to="/settings/email/rules"
              class="hover:text-ink"
              data-testid="filtered-by"
              >Sorted by the rule “{{ message.filteredBy.name }}”</RouterLink
            >
          </div>
        </div>
      </div>

      <div
        v-if="message.folder === 'scheduled'"
        class="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-ui border border-line bg-card px-3 py-2 text-px-13"
        data-testid="scheduled-banner"
      >
        <CalendarClock :size="15" class="text-muted" />
        <span class="mr-auto">
          <template v-if="message.sending === 'unsure'">
            <strong class="font-semibold">Chatter can’t tell whether this went.</strong>
            The connection to the mail server broke off just then. Look in your mailbox’s Sent
            folder. Nothing more is sent until you’ve answered.
          </template>
          <template v-else-if="message.sending === 'sending' || !message.sendAt"
            >Sending now…</template
          >
          <template v-else-if="message.sending && Date.parse(message.sendAt) < Date.now()">
            Waiting for one of your devices to send it. It was to go
            {{ whenLabel(message.sendAt) }}.
          </template>
          <template v-else>Sends {{ whenLabel(message.sendAt) }}</template>
        </span>
        <template v-if="message.sending === 'unsure'">
          <button
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            data-testid="sent-yes"
            @click="settle(true)"
          >
            It was sent
          </button>
          <button
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            data-testid="sent-no"
            @click="settle(false)"
          >
            It wasn’t sent
          </button>
        </template>
        <template v-else-if="message.sendAt && message.sending !== 'sending'">
          <button
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            data-testid="scheduled-edit"
            @click="cancelScheduled(true)"
          >
            Edit
          </button>
          <button
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            data-testid="scheduled-cancel"
            @click="cancelScheduled(false)"
          >
            Don't send
          </button>
        </template>
      </div>
      <p
        v-if="message.folder === 'sent' && message.sendAt"
        class="mt-4 flex items-center gap-2 rounded-ui border border-line bg-card px-3 py-2 text-px-13"
        data-testid="late-banner"
      >
        <Clock :size="15" class="text-muted" />
        This was to go {{ whenLabel(message.sendAt) }}. It went when one of your devices next had
        Chatter open.
      </p>
      <p
        v-if="message.folder === 'snoozed' && message.snoozedUntil"
        class="mt-4 flex items-center gap-2 rounded-ui border border-line bg-card px-3 py-2 text-px-13"
        data-testid="snoozed-banner"
      >
        <Clock :size="15" class="text-muted" />
        Snoozed until {{ whenLabel(message.snoozedUntil) }}. It comes back to your Inbox then.
      </p>
      <p
        v-if="message.isMuted"
        class="mt-4 flex items-center gap-2 rounded-ui border border-line bg-card px-3 py-2 text-px-13"
        data-testid="muted-banner"
      >
        <BellOff :size="15" class="text-muted" />
        <span class="mr-auto">Muted: new replies in this conversation skip your Inbox.</span>
        <button type="button" class="font-medium text-ink-2 hover:text-ink" @click="toggleMute">
          Unmute
        </button>
      </p>
      <div
        v-if="message.unsubscribe && received"
        class="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-px-12.5 text-muted"
        data-testid="unsubscribe-bar"
      >
        <span>{{
          unsubscribed ? 'You asked to unsubscribe from this list.' : 'From a mailing list.'
        }}</span>
        <button
          v-if="!unsubscribed"
          type="button"
          class="font-medium text-ink-2 underline-offset-2 hover:text-ink hover:underline"
          :disabled="unsubscribing"
          data-testid="unsubscribe"
          @click="unsubscribe"
        >
          {{ unsubscribing ? 'Unsubscribing…' : 'Unsubscribe' }}
        </button>
      </div>

      <div
        v-if="message.blockedImages && !showingImages"
        class="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-ui border border-line bg-card px-3 py-2 text-px-12.5 text-muted"
        data-testid="images-blocked"
      >
        <span class="min-w-[200px] flex-1">
          Chatter didn't load {{ message.blockedImages }} picture{{
            message.blockedImages === 1 ? '' : 's'
          }}
          from elsewhere, which can tell the sender when you read this.
        </span>
        <span class="flex gap-3">
          <button
            type="button"
            class="font-medium text-ink-2 hover:text-ink"
            :disabled="loadingImages"
            data-testid="show-images"
            @click="showImages(false)"
          >
            {{ loadingImages ? 'Loading…' : 'Show pictures' }}
          </button>
          <button
            v-if="message.from?.address && received"
            type="button"
            class="font-medium text-ink-2 hover:text-ink"
            :disabled="loadingImages"
            data-testid="always-show-images"
            @click="showImages(true)"
          >
            Always from this sender
          </button>
        </span>
      </div>
      <p
        v-else-if="message.senderTrusted && message.imagesShown"
        class="mt-4 text-px-12.5 text-subtle"
        data-testid="images-trusted"
      >
        Pictures from {{ message.from?.address }} are always shown.
        <button type="button" class="font-medium text-ink-2 hover:text-ink" @click="stopTrusting">
          Stop
        </button>
      </p>

      <section
        v-if="message.invite"
        class="mt-5 rounded-card border border-line bg-card p-4"
        aria-label="Invitation"
        data-testid="invite"
      >
        <div class="flex items-start gap-3">
          <CalendarDays :size="20" class="mt-0.5 shrink-0 text-brand" />
          <div class="min-w-0 flex-1">
            <p class="text-px-12 font-semibold text-muted uppercase">
              {{
                message.invite.method === 'CANCEL' || message.invite.status === 'CANCELLED'
                  ? 'Cancelled'
                  : message.invite.method === 'REQUEST'
                    ? 'Invitation'
                    : 'Event'
              }}
            </p>
            <h2
              class="mt-0.5 font-semibold break-words"
              :class="message.invite.method === 'CANCEL' && 'line-through'"
            >
              {{ message.invite.summary || message.subject || 'Event' }}
            </h2>
            <p class="mt-1 text-px-13.5 text-ink-2" data-testid="invite-when">
              {{ inviteWhen(message.invite) }}
            </p>
            <p v-if="message.invite.location" class="text-px-13.5 break-words text-muted">
              {{ message.invite.location }}
            </p>
            <p v-if="message.invite.organizer" class="mt-1 text-px-12.5 text-muted">
              From {{ message.invite.organizer.name || message.invite.organizer.address }}
              <template v-if="message.invite.attendees.length">
                · {{ message.invite.attendees.length }} guest{{
                  message.invite.attendees.length === 1 ? '' : 's'
                }}
              </template>
            </p>
          </div>
        </div>
        <div class="mt-3 flex flex-wrap items-center gap-2">
          <template v-if="message.invite.method === 'REQUEST' && message.invite.organizer">
            <span class="mr-1 text-px-13 text-muted">Going?</span>
            <button
              v-for="choice in [
                { value: 'accepted', label: 'Yes' },
                { value: 'tentative', label: 'Maybe' },
                { value: 'declined', label: 'No' },
              ] as const"
              :key="choice.value"
              type="button"
              :class="
                button({
                  variant: message.invite.response === choice.value ? 'primary' : 'secondary',
                  size: 'sm',
                })
              "
              :aria-pressed="message.invite.response === choice.value"
              :disabled="answering"
              :data-testid="`rsvp-${choice.value}`"
              @click="rsvp(choice.value)"
            >
              {{ choice.label }}
            </button>
          </template>
          <button
            type="button"
            :class="[button({ variant: 'ghost', size: 'sm' }), 'ml-auto']"
            data-testid="add-to-calendar"
            @click="addToCalendar"
          >
            <CalendarPlus :size="14" /> Add to calendar
          </button>
        </div>
      </section>

      <div v-if="message.html || message.textBody.trim() || !message.invite" class="mt-5">
        <MessageBody :html="message.html" :text="message.textBody" />
      </div>

      <ul v-if="message.attachments.length" class="mt-5 flex flex-wrap gap-2" aria-label="Files">
        <li v-for="file in message.attachments" :key="file.id">
          <button
            type="button"
            :class="button({ variant: 'secondary', size: 'sm' })"
            :title="`Download ${file.filename}`"
            @click="save(file.id, file.filename)"
          >
            <Paperclip :size="14" />
            <span class="max-w-[220px] truncate">{{ file.filename }}</span>
            <span class="text-subtle">{{ fileSize(file.size) }}</span>
            <Download :size="14" class="text-muted" />
          </button>
        </li>
      </ul>

      <section v-if="others.length" class="mt-8 border-t border-line pt-4" data-testid="thread">
        <h2 class="text-px-12.5 font-semibold text-muted">
          {{ others.length }} more in this conversation
        </h2>
        <ul class="mt-2 flex flex-col">
          <li v-for="m in others" :key="m.id">
            <button
              type="button"
              class="flex w-full cursor-pointer items-baseline gap-3 rounded-ui px-2 py-1.5 text-left text-px-13.5 hover:bg-card"
              @click="openMessage(m, inWindow() ? 'window' : 'main')"
            >
              <span class="w-32 shrink-0 truncate font-medium">{{
                m.folder === 'sent' ? 'You' : displayName(m.from) || 'Unknown'
              }}</span>
              <span class="min-w-0 flex-1 truncate text-muted">{{ m.snippet || m.subject }}</span>
              <span class="shrink-0 text-px-12 text-subtle">{{ listDate(m.date) }}</span>
            </button>
          </li>
        </ul>
      </section>
    </article>
  </div>
</template>
