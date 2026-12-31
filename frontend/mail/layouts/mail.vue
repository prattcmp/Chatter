<script setup lang="ts">
/**
 * The main window: folders on the left (a drawer on a phone, collapsible
 * elsewhere, like Chatter's chat list), the open folder's messages, and the
 * pane (the page: a message, the composer, or nothing chosen).
 *
 * On a phone one column shows at a time: the list, or the pane over it. In the
 * iOS app, a left-to-right swipe on a message closes it.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { paneKey } from '~/mail/lib/pane_key'
import { toast } from 'vue-sonner'
import {
  Archive,
  CalendarClock,
  Check,
  CheckCheck,
  Clock,
  File,
  Inbox,
  Mail,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  SquarePen,
  Flag,
  Folder as FolderIcon,
  FolderInput,
  Plus,
  Tag,
  Trash2,
  X,
} from '@lucide/vue'
import {
  FOLDERS,
  FOLDER_NAMES,
  MOVE_TARGETS as DROP_TARGETS,
  accountOfList,
  labelOfList,
  customFolderOfList,
  type Folder,
  type ListFolder,
} from '@shared/mail/folders'
import { FLAG_COLORS, FLAG_HEX, FLAG_NAMES, type FlagColor } from '@shared/mail/flags'
import DropdownMenu from '~/mail/components/dropdown_menu.vue'
import { ask } from '~/mail/lib/ask'
import { createLabel, labelById, labelState, loadLabels } from '~/mail/lib/labels_store'
import {
  createCustomFolder,
  customFolderById,
  folderState,
  loadCustomFolders,
} from '~/mail/lib/folders_store'
import AppLayout from '~/layouts/app.vue'
import ProviderIcon from '~/mail/components/provider_icon.vue'
import AskDialog from '~/mail/components/ask_dialog.vue'
import MailGate from '~/mail/components/mail_gate.vue'
import MessageList from '~/mail/components/message_list.vue'
import SignInHere from '~/mail/components/sign_in_here.vue'
import SwipeToClose from '~/mail/components/swipe_to_close.vue'
import WhenMenu from '~/mail/components/when_menu.vue'
import { whenLabel } from '~/mail/lib/when'
import { appState, mailGated, type AccountSummary } from '~/mail/lib/app_state'
import { onReselect } from '~/lib/areas'
import { isIosApp } from '~/lib/native'
import { privateMail } from '~/mail/lib/private_mail'
import { mail, type ListFilter } from '~/mail/lib/mail'
import {
  bulkChange,
  checkMail,
  loadCounts,
  loadFolder,
  refresh,
  selectAll,
  store,
} from '~/mail/lib/mailbox_store'
import { syncLocalSearch } from '~/mail/lib/local_search'
import { useShortcuts } from '~/mail/composables/use_shortcuts'
import { announceChange, onMailChanged } from '~/mail/lib/windows'
import { isPhoneWidth, PHONE_QUERY } from '~/mail/lib/platform'
import { useOpen } from '~/mail/composables/use_open'
import { button, drawerButton, iconButton, menuItem, nav } from '~/styles'

defineOptions({ layout: AppLayout })

const route = useRoute()
const router = useRouter()
const { openDraft } = useOpen()

const folder = computed(() => route.params.folder as ListFolder)
/** Mail is kept encrypted, and this device can't open it (yet). */
/** Older mail still coming in for some account (the list fills as batches land, watch_mail.ts). */
const olderMailComing = computed(() =>
  Boolean(appState.mail?.accounts.some((account) => account.backfilling))
)
/** The label listed (/mail/label-12), or null for a folder. */
const listLabel = computed(() => labelOfList(folder.value))
/** What the list is called: the folder's name, or the label's. */
/** The folder of your own listed (/mail/folder-3), or null. */
const listCustom = computed(() => customFolderOfList(folder.value))
/** The mailbox whose own Inbox is listed (/mail/account-5), or null. */
const listAccount = computed(() => accountOfList(folder.value))
/** The folder the listed messages are in: a mailbox's list is its Inbox. */
const inFolder = computed(() => (listAccount.value ? 'inbox' : folder.value))
const listName = computed(() => {
  if (listAccount.value) {
    const id = listAccount.value
    return appState.mail?.accounts.find((a) => a.id === id)?.label ?? 'Mailbox'
  }
  if (listLabel.value) return labelById(listLabel.value)?.name ?? 'Label'
  if (listCustom.value) return customFolderById(listCustom.value)?.name ?? 'Folder'
  return FOLDER_NAMES[folder.value as Folder]
})
const paneOpen = computed(() => route.name !== 'folder')

/**
 * Not in browsers: there the same swipe from the edge goes back a page. Nor in
 * the composer, where a swipe could be meant for the text.
 */
const swipeCloses = computed(() => isIosApp() && route.name === 'message')

const phoneQuery = window.matchMedia(PHONE_QUERY)
const phone = ref(phoneQuery.matches)
const onWidth = () => (phone.value = phoneQuery.matches)
phoneQuery.addEventListener('change', onWidth)
onBeforeUnmount(() => phoneQuery.removeEventListener('change', onWidth))
/** The list lies below an open message, for a swipe to uncover: seen, but out of reach. */
const listBelow = computed(() => phone.value && swipeCloses.value)

const ICONS = {
  inbox: Inbox,
  snoozed: Clock,
  drafts: File,
  scheduled: CalendarClock,
  sent: Send,
  archive: Archive,
  junk: ShieldAlert,
  trash: Trash2,
  custom: FolderIcon,
}

/** Inbox and Junk count what's unread; Drafts, Snoozed and Scheduled count everything in them. */
function badge(name: Folder) {
  const counts = store.counts?.[name]
  if (!counts) return 0
  if (name === 'drafts' || name === 'snoozed' || name === 'scheduled') return counts.total
  if (name === 'inbox' || name === 'junk') return counts.unread
  return 0
}

/* --------------------------------- Sidebar -------------------------------- */

/**
 * Each mailbox's own Inbox, once there's more than one to tell apart, or one
 * that's left out of the unified Inbox (this is where it's found).
 */
const mailboxes = computed(() => {
  const accounts = appState.mail?.accounts ?? []
  const shown = accounts.filter((a) => a.canFetch || a.inUnifiedInbox === false)
  return shown.length > 1 || shown.some((a) => a.inUnifiedInbox === false) ? shown : []
})
/** Accounts not listed there: only named, at the bottom. */
const otherAccounts = computed(() =>
  (appState.mail?.accounts ?? []).filter((a) => !mailboxes.value.includes(a))
)
function mailboxTitle(account: AccountSummary) {
  const where = account.inUnifiedInbox === false ? `${account.label}, not in the Inbox` : ''
  return account.lastSyncError ?? (where || account.label)
}

const COLLAPSED_KEY = 'chatter.mail.sidebar.collapsed'
const collapsed = ref(false)
const drawerOpen = ref(false)
try {
  collapsed.value = localStorage.getItem(COLLAPSED_KEY) === '1'
} catch {
  // Storage unavailable: expanded.
}

function toggleSidebar() {
  if (isPhoneWidth()) {
    drawerOpen.value = !drawerOpen.value
    return
  }
  collapsed.value = !collapsed.value
  try {
    localStorage.setItem(COLLAPSED_KEY, collapsed.value ? '1' : '0')
  } catch {
    // Not remembered; fine.
  }
}

watch(
  () => route.fullPath,
  () => (drawerOpen.value = false)
)

/** Picking the Email tab while on it: back to the list, then to the Inbox. */
onBeforeUnmount(
  onReselect('email', () => {
    void router.push(paneOpen.value ? `/mail/${folder.value}` : '/mail/inbox')
  })
)

/* ---------------------------------- List ---------------------------------- */

const search = ref('')
let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(search, (value) => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => void loadFolder(folder.value, value.trim()), 250)
})

watch(
  folder,
  (name) => {
    search.value = ''
    void loadFolder(name, '', null)
  },
  { immediate: true }
)

const FILTERS: { value: ListFilter | null; label: string }[] = [
  { value: null, label: 'All' },
  { value: 'unread', label: 'Unread' },
  { value: 'starred', label: 'Flagged' },
  { value: 'attachments', label: 'Has files' },
]
function setFilter(value: ListFilter | null) {
  void loadFolder(folder.value, store.query, value)
}

const allSelected = computed(
  () => store.messages.length > 0 && store.selected.length === store.messages.length
)
const MOVE_TARGETS = computed<Folder[]>(() =>
  (['inbox', 'archive', 'junk'] as Folder[]).filter((f) => f !== inFolder.value)
)
const selectedMessages = computed(() => store.messages.filter((m) => store.selected.includes(m.id)))
const anyUnread = computed(() => selectedMessages.value.some((m) => !m.isRead))
const anyUnstarred = computed(() => selectedMessages.value.some((m) => !m.isStarred))

function bulkDelete() {
  if (folder.value === 'trash' && !confirm(`Delete ${store.selected.length} messages for good?`))
    return
  void bulkChange('delete')
}

const searchInput = ref<HTMLInputElement | null>(null)
useShortcuts({
  newMessage,
  focusSearch: () => searchInput.value?.focus(),
  checkMail: () => void checkMail(),
})

function newMessage() {
  drawerOpen.value = false
  void openDraft(null)
}

/* ---------------------------- Mark all as read ---------------------------- */

const unreadHere = computed(() => {
  if (listLabel.value || listCustom.value) return 0
  if (listAccount.value) return store.mailboxes[listAccount.value]?.unread ?? 0
  return store.counts?.[folder.value as Folder]?.unread ?? 0
})

async function markAllRead() {
  try {
    const { changed } = await mail.markAllRead(inFolder.value as Folder, listAccount.value)
    if (changed) toast.success(`Marked ${changed} message${changed === 1 ? '' : 's'} as read.`)
    announceChange()
    await refresh()
  } catch (error) {
    toast.error((error as Error).message)
  }
}

function bulkSnooze(until: Date) {
  void bulkChange('snooze', undefined, store.selected, until.toISOString()).then(
    (done) => done && toast.success(`Snoozed until ${whenLabel(until)}.`)
  )
}

/* ------------------------ Flags and labels on ticked ------------------------ */

function bulkFlag(color: FlagColor | null, close: () => void) {
  close()
  void bulkChange(color ? 'star' : 'unstar', undefined, store.selected, undefined, {
    flagColor: color ?? undefined,
  })
}

function bulkLabel(labelId: number, close: () => void) {
  close()
  const all = selectedMessages.value.every((m) => m.labelIds.includes(labelId))
  void bulkChange(all ? 'unlabel' : 'label', undefined, store.selected, undefined, { labelId })
}

async function newLabel() {
  const name = await ask('New label', { label: 'Label name', action: 'Add' })
  if (!name) return null
  try {
    return await createLabel(name.slice(0, 60))
  } catch (error) {
    toast.error((error as Error).message)
    return null
  }
}

async function bulkNewLabel(close: () => void) {
  close()
  const label = await newLabel()
  if (label) void bulkChange('label', undefined, store.selected, undefined, { labelId: label.id })
}

/* ------------------------ Dragging messages to folders ------------------------ */

const dropTarget = ref<string | null>(null)

function canDrop(name: Folder) {
  return (DROP_TARGETS as Folder[]).includes(name) && name !== inFolder.value
}

type DropName = Folder | `label-${number}` | `folder-${number}`

function onDragOver(event: DragEvent, name: DropName) {
  const target =
    labelOfList(name) || customFolderOfList(name) ? name !== folder.value : canDrop(name as Folder)
  if (!target || !event.dataTransfer?.types.includes('application/x-chatter-mail-ids')) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  dropTarget.value = name
}

function onDrop(event: DragEvent, name: DropName) {
  dropTarget.value = null
  const raw = event.dataTransfer?.getData('application/x-chatter-mail-ids')
  const labelId = labelOfList(name)
  const customFolderId = customFolderOfList(name)
  if (!raw || (!labelId && !customFolderId && !canDrop(name as Folder))) return
  event.preventDefault()
  const ids = raw
    .split(',')
    .map(Number)
    // Mail kept on this computer has negative ids.
    .filter((id) => Number.isInteger(id) && id !== 0)
  if (!ids.length) return
  // Onto a label: the messages get it. Onto a folder: they move there.
  if (labelId) void bulkChange('label', undefined, ids, undefined, { labelId })
  else if (customFolderId) {
    void bulkChange('move', 'custom', ids, undefined, { customFolderId })
  } else
    void bulkChange(
      name === 'trash' ? 'delete' : 'move',
      name === 'trash' ? undefined : (name as Folder),
      ids
    )
}

/* ---------------------------- Folders of your own --------------------------- */

async function newFolder() {
  const name = await ask('New folder', { label: 'Folder name', action: 'Add' })
  if (!name) return null
  try {
    return await createCustomFolder(name.slice(0, 200))
  } catch (error) {
    toast.error((error as Error).message)
    return null
  }
}

function bulkMoveToCustom(id: number, close: () => void) {
  close()
  void bulkChange('move', 'custom', store.selected, undefined, { customFolderId: id })
}

async function bulkMoveToNewFolder(close: () => void) {
  close()
  const created = await newFolder()
  if (created) void bulkMoveToCustom(created.id, () => {})
}

async function emptyTrash() {
  if (!confirm('Delete everything in Trash for good?')) return
  try {
    const { deleted } = await mail.emptyTrash()
    toast.success(`Deleted ${deleted} message${deleted === 1 ? '' : 's'} for good.`)
    await refresh()
  } catch (error) {
    toast.error((error as Error).message)
  }
}

/* ------------------------------ Staying fresh ----------------------------- */

// Another window sent, saved or moved something.
const stopListening = onMailChanged((change) => {
  void refresh()
  void loadLabels()
  void loadCustomFolders()
  if (change.sendingIn) setTimeout(() => void refresh(), (change.sendingIn + 2.5) * 1000)
})

// New mail: look again when the app comes back to the front. Every few
// minutes, whichever tab is open, lib/watch_mail.ts checks for more.
function onVisible() {
  if (document.visibilityState === 'visible') void refresh()
}
onMounted(() => {
  void loadCounts()
  void loadLabels()
  void loadCustomFolders()
  // The searchable copy of mail on this device (the phone app).
  void syncLocalSearch(true)
  document.addEventListener('visibilitychange', onVisible)
})
onBeforeUnmount(() => {
  stopListening()
  document.removeEventListener('visibilitychange', onVisible)
})
</script>

<template>
  <!-- Everything between the app header and the tabs at the bottom of a phone (see layouts/app.vue). -->
  <div
    class="relative flex h-[calc(100dvh-60px-env(safe-area-inset-top)-var(--banner-space)-var(--tabs-space))] w-full overflow-hidden"
    data-testid="mail-layout"
  >
    <div
      v-if="mailGated"
      class="absolute inset-0 z-40 flex flex-col overflow-y-auto bg-paper"
      data-testid="mail-gate"
    >
      <MailGate />
    </div>
    <!-- Phone: tap outside the drawer to close it. -->
    <div
      v-if="drawerOpen"
      class="fixed inset-0 z-20 bg-black/30 min-[721px]:hidden"
      aria-hidden="true"
      @click="drawerOpen = false"
    />

    <aside
      :class="[
        'flex shrink-0 flex-col border-r border-line bg-card transition-[width,translate] duration-200',
        collapsed ? 'w-0 overflow-hidden border-r-0 min-[721px]:w-0' : 'w-[220px]',
        'max-[720px]:fixed max-[720px]:inset-y-0 max-[720px]:left-0 max-[720px]:z-30 max-[720px]:w-[260px] max-[720px]:border-r',
        'max-[720px]:pt-[env(safe-area-inset-top)] max-[720px]:pb-[env(safe-area-inset-bottom)]',
        drawerOpen ? 'max-[720px]:translate-x-0' : 'max-[720px]:-translate-x-full',
      ]"
      aria-label="Folders"
      data-testid="sidebar"
    >
      <div class="flex h-14 shrink-0 items-center gap-2 border-b border-line px-3">
        <button
          type="button"
          :class="['flex-1', button({ size: 'sm' })]"
          data-testid="new-message"
          @click="newMessage"
        >
          <SquarePen :size="15" /> New message
        </button>
        <button
          type="button"
          :class="iconButton"
          title="Hide folders"
          aria-label="Hide folders"
          @click="toggleSidebar"
        >
          <PanelLeftClose :size="16" />
        </button>
      </div>
      <nav
        class="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2 compact:gap-0.5"
        data-testid="mail-folders"
      >
        <RouterLink
          v-for="name in FOLDERS"
          :key="name"
          :to="`/mail/${name}`"
          :aria-current="name === folder ? 'page' : undefined"
          :class="[nav.folderItem, dropTarget === name && 'ring-2 ring-brand ring-inset']"
          :data-testid="`folder-${name}`"
          @click="drawerOpen = false"
          @dragover="onDragOver($event, name)"
          @dragleave="dropTarget === name && (dropTarget = null)"
          @drop="onDrop($event, name)"
        >
          <component :is="ICONS[name]" :size="16" class="shrink-0" />
          <span class="flex-1">{{ FOLDER_NAMES[name] }}</span>
          <span v-if="badge(name)" class="text-px-12 font-semibold text-ink-2">{{
            badge(name)
          }}</span>
        </RouterLink>
        <template v-if="mailboxes.length">
          <div class="mt-4 px-3 pb-1 compact:mt-3">
            <span class="text-px-12 font-semibold text-muted">Mailboxes</span>
          </div>
          <RouterLink
            v-for="account in mailboxes"
            :key="account.id"
            :to="`/mail/account-${account.id}`"
            :aria-current="folder === `account-${account.id}` ? 'page' : undefined"
            :class="nav.folderItem"
            :title="mailboxTitle(account)"
            data-testid="sidebar-mailbox"
            @click="drawerOpen = false"
          >
            <ProviderIcon :provider="account.provider" :size="16" />
            <span :class="['flex-1 truncate', account.lastSyncError && 'text-danger']">{{
              account.label
            }}</span>
            <span
              v-if="store.mailboxes[account.id]?.unread"
              class="text-px-12 font-semibold text-ink-2"
              >{{ store.mailboxes[account.id].unread }}</span
            >
          </RouterLink>
        </template>
        <div class="mt-4 flex items-center justify-between px-3 pb-1 compact:mt-3">
          <span class="text-px-12 font-semibold text-muted">Folders</span>
          <button
            type="button"
            class="grid size-6 cursor-pointer place-items-center rounded text-muted hover:text-ink"
            title="New folder"
            aria-label="New folder"
            data-testid="new-folder"
            @click="newFolder"
          >
            <Plus :size="14" />
          </button>
        </div>
        <RouterLink
          v-for="custom in folderState.list"
          :key="custom.id"
          :to="`/mail/folder-${custom.id}`"
          :aria-current="folder === `folder-${custom.id}` ? 'page' : undefined"
          :class="[
            nav.folderItem,
            dropTarget === `folder-${custom.id}` && 'ring-2 ring-brand ring-inset',
          ]"
          data-testid="sidebar-folder"
          @click="drawerOpen = false"
          @dragover="onDragOver($event, `folder-${custom.id}`)"
          @dragleave="dropTarget === `folder-${custom.id}` && (dropTarget = null)"
          @drop="onDrop($event, `folder-${custom.id}`)"
        >
          <FolderIcon :size="16" class="shrink-0" />
          <span class="flex-1 truncate" :title="custom.name">{{ custom.name }}</span>
          <span v-if="custom.unread" class="text-px-12 font-semibold text-ink-2">{{
            custom.unread
          }}</span>
        </RouterLink>
        <p
          v-if="folderState.loaded && !folderState.list.length"
          class="px-3 py-1 text-px-12.5 text-subtle"
        >
          Add folders of your own with +.
        </p>
        <div class="mt-4 flex items-center justify-between px-3 pb-1 compact:mt-3">
          <span class="text-px-12 font-semibold text-muted">Labels</span>
          <button
            type="button"
            class="grid size-6 cursor-pointer place-items-center rounded text-muted hover:text-ink"
            title="New label"
            aria-label="New label"
            data-testid="new-label"
            @click="newLabel"
          >
            <Plus :size="14" />
          </button>
        </div>
        <RouterLink
          v-for="label in labelState.list"
          :key="label.id"
          :to="`/mail/label-${label.id}`"
          :aria-current="folder === `label-${label.id}` ? 'page' : undefined"
          :class="[
            nav.folderItem,
            dropTarget === `label-${label.id}` && 'ring-2 ring-brand ring-inset',
          ]"
          data-testid="sidebar-label"
          @click="drawerOpen = false"
          @dragover="onDragOver($event, `label-${label.id}`)"
          @dragleave="dropTarget === `label-${label.id}` && (dropTarget = null)"
          @drop="onDrop($event, `label-${label.id}`)"
        >
          <span
            class="mx-[3px] size-2.5 shrink-0 rounded-full"
            :style="{ background: FLAG_HEX[label.color] }"
          />
          <span class="flex-1 truncate">{{ label.name }}</span>
          <span v-if="label.unread" class="text-px-12 font-semibold text-ink-2">{{
            label.unread
          }}</span>
        </RouterLink>
        <p
          v-if="labelState.loaded && !labelState.list.length"
          class="px-3 py-1 text-px-12.5 text-subtle"
        >
          Add labels with + to tag messages in any folder.
        </p>
      </nav>
      <div
        v-if="appState.user"
        class="flex shrink-0 flex-col gap-0.5 border-t border-line px-4 py-3 text-px-12.5 text-muted"
      >
        <span
          v-for="account in otherAccounts"
          :key="account.id"
          class="truncate"
          :class="account.lastSyncError && 'text-danger'"
          :title="account.lastSyncError ?? account.label"
          >{{ account.label }}</span
        >
        <RouterLink
          to="/settings/email/accounts"
          class="mt-1 font-medium text-ink-2 hover:text-ink"
          >{{ appState.mail?.accounts.length ? 'Accounts' : 'Add a mail account' }}</RouterLink
        >
      </div>
    </aside>

    <section
      :class="[
        'flex min-w-0 shrink-0 flex-col border-r border-line bg-card min-[721px]:w-[360px] max-[720px]:flex-1',
        paneOpen && !swipeCloses ? 'max-[720px]:hidden' : '',
      ]"
      :inert="listBelow"
      aria-label="Messages"
    >
      <div class="flex h-14 shrink-0 items-center gap-2 border-b border-line px-3">
        <button
          type="button"
          :class="[drawerButton, collapsed ? '' : 'min-[721px]:hidden']"
          title="Show folders"
          aria-label="Show folders"
          data-testid="sidebar-show"
          @click="toggleSidebar"
        >
          <Menu :size="22" class="min-[721px]:hidden" />
          <PanelLeftOpen :size="22" class="max-[720px]:hidden" />
        </button>
        <h1 class="flex-1 truncate px-1 text-sm font-semibold">{{ listName }}</h1>
        <button
          v-if="unreadHere && folder !== 'drafts'"
          type="button"
          :class="iconButton"
          title="Mark all as read"
          aria-label="Mark all as read"
          data-testid="mark-all-read"
          @click="markAllRead"
        >
          <CheckCheck :size="15" />
        </button>
        <button
          v-if="folder === 'trash' && store.messages.length"
          type="button"
          :class="button({ variant: 'ghost', size: 'sm' })"
          @click="emptyTrash"
        >
          Empty
        </button>
        <span
          v-if="olderMailComing"
          class="text-px-12 whitespace-nowrap text-muted max-[520px]:hidden"
          data-testid="older-mail"
        >
          Fetching older mail…
        </span>
        <button
          type="button"
          :class="iconButton"
          :title="appState.mail?.canFetch ? 'Check for new mail' : 'Refresh'"
          aria-label="Check for new mail"
          data-testid="refresh"
          @click="checkMail()"
        >
          <RefreshCw
            :size="15"
            :class="(store.syncing || store.loading) && !store.quiet ? 'animate-spin' : ''"
          />
        </button>
        <!-- Phone: write from the list too (the drawer is a tap away). -->
        <button
          type="button"
          :class="[iconButton, 'min-[721px]:hidden']"
          title="New message"
          aria-label="New message"
          @click="newMessage"
        >
          <SquarePen :size="15" />
        </button>
      </div>
      <div class="shrink-0 border-b border-line px-3 py-2">
        <label class="relative block">
          <span class="sr-only">Search {{ listName }}</span>
          <Search
            :size="14"
            class="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-subtle"
          />
          <input
            ref="searchInput"
            v-model="search"
            type="search"
            :placeholder="`Search ${listName}`"
            class="h-8 w-full rounded-ui border border-line-2 bg-field pr-8 pl-8 text-px-13.5 text-ink placeholder:text-subtle focus:border-brand focus:shadow-[0_0_0_3px_var(--ring)] focus:outline-none pointer-coarse:text-touch [&::-webkit-search-cancel-button]:appearance-none"
            data-testid="search"
          />
          <button
            v-if="search"
            type="button"
            class="absolute top-1/2 right-2 -translate-y-1/2 text-subtle hover:text-ink"
            aria-label="Clear search"
            @click="search = ''"
          >
            <X :size="14" />
          </button>
        </label>
      </div>
      <div
        v-if="store.selected.length"
        class="flex h-11 shrink-0 items-center gap-1 border-b border-line px-3"
        role="toolbar"
        aria-label="Change selected messages"
        data-testid="bulk-toolbar"
      >
        <input
          type="checkbox"
          :checked="allSelected"
          class="size-4 cursor-pointer accent-[var(--btn)]"
          aria-label="Select all"
          @change="selectAll(!allSelected)"
        />
        <span class="mr-auto pl-2 text-px-13 font-medium"
          >{{ store.selected.length }} selected</span
        >
        <button
          type="button"
          :class="iconButton"
          :title="anyUnread ? 'Mark as read' : 'Mark as unread'"
          :aria-label="anyUnread ? 'Mark as read' : 'Mark as unread'"
          data-testid="bulk-read"
          @click="bulkChange(anyUnread ? 'read' : 'unread')"
        >
          <Check :size="15" />
        </button>
        <DropdownMenu label="Flag" :button-class="iconButton" testid="bulk-flag">
          <template #trigger><Flag :size="15" /></template>
          <template #default="{ close }">
            <button
              v-for="color in FLAG_COLORS"
              :key="color"
              type="button"
              role="menuitem"
              :class="menuItem"
              :data-testid="`bulk-flag-${color}`"
              @click="bulkFlag(color, close)"
            >
              <Flag :size="14" :style="{ color: FLAG_HEX[color], fill: FLAG_HEX[color] }" />
              {{ FLAG_NAMES[color] }}
            </button>
            <button
              v-if="!anyUnstarred"
              type="button"
              role="menuitem"
              :class="menuItem"
              @click="bulkFlag(null, close)"
            >
              <Flag :size="14" class="text-muted" /> Remove flag
            </button>
          </template>
        </DropdownMenu>
        <DropdownMenu label="Move to a folder" :button-class="iconButton" testid="bulk-move">
          <template #trigger><FolderInput :size="15" /></template>
          <template #default="{ close }">
            <p class="px-3 pt-1.5 pb-1 text-px-12 font-semibold text-muted">Move to</p>
            <button
              v-for="custom in folderState.list.filter((f) => `folder-${f.id}` !== folder)"
              :key="custom.id"
              type="button"
              role="menuitem"
              :class="menuItem"
              data-testid="bulk-move-folder"
              @click="bulkMoveToCustom(custom.id, close)"
            >
              <FolderIcon :size="14" class="text-muted" />
              <span class="truncate">{{ custom.name }}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              :class="menuItem"
              @click="bulkMoveToNewFolder(close)"
            >
              <Plus :size="14" class="text-muted" /> New folder…
            </button>
          </template>
        </DropdownMenu>
        <DropdownMenu label="Label" :button-class="iconButton" testid="bulk-label">
          <template #trigger><Tag :size="15" /></template>
          <template #default="{ close }">
            <button
              v-for="label in labelState.list"
              :key="label.id"
              type="button"
              role="menuitemcheckbox"
              :aria-checked="selectedMessages.every((m) => m.labelIds.includes(label.id))"
              :class="menuItem"
              @click="bulkLabel(label.id, close)"
            >
              <span class="size-2.5 rounded-full" :style="{ background: FLAG_HEX[label.color] }" />
              <span class="flex-1 truncate">{{ label.name }}</span>
              <span
                v-if="selectedMessages.every((m) => m.labelIds.includes(label.id))"
                class="text-px-12 text-muted"
                >✓</span
              >
            </button>
            <button type="button" role="menuitem" :class="menuItem" @click="bulkNewLabel(close)">
              <Plus :size="14" class="text-muted" /> New label…
            </button>
          </template>
        </DropdownMenu>
        <WhenMenu
          v-if="['inbox', 'archive', 'junk', 'snoozed'].includes(inFolder)"
          purpose="snooze"
          label="Snooze until"
          :button-class="iconButton"
          testid="bulk-snooze"
          @pick="bulkSnooze"
        >
          <Clock :size="15" />
        </WhenMenu>
        <button
          v-for="target in MOVE_TARGETS"
          :key="target"
          type="button"
          :class="iconButton"
          :title="`Move to ${FOLDER_NAMES[target]}`"
          :aria-label="`Move to ${FOLDER_NAMES[target]}`"
          :data-testid="`bulk-move-${target}`"
          @click="bulkChange('move', target)"
        >
          <component :is="ICONS[target]" :size="15" />
        </button>
        <button
          type="button"
          :class="iconButton"
          :title="folder === 'trash' ? 'Delete for good' : 'Move to Trash'"
          aria-label="Delete"
          data-testid="bulk-delete"
          @click="bulkDelete"
        >
          <Trash2 :size="15" />
        </button>
        <button
          type="button"
          :class="iconButton"
          title="Clear selection"
          aria-label="Clear selection"
          @click="selectAll(false)"
        >
          <X :size="15" />
        </button>
      </div>
      <div
        v-else
        class="flex shrink-0 gap-1 overflow-x-auto [scrollbar-width:none] border-b border-line px-3 py-1.5"
        role="group"
        aria-label="Show"
      >
        <button
          v-for="f in FILTERS"
          :key="f.label"
          type="button"
          :aria-pressed="store.filter === f.value"
          class="h-7 shrink-0 cursor-pointer rounded-full px-2.5 text-px-12.5 font-medium text-muted hover:text-ink aria-pressed:bg-[color-mix(in_oklab,var(--brand)_14%,var(--card))] aria-pressed:text-ink"
          :data-testid="`filter-${f.value ?? 'all'}`"
          @click="setFilter(f.value)"
        >
          {{ f.label }}
        </button>
      </div>
      <p
        v-if="privateMail.filling && !store.messages.length"
        class="px-6 py-12 text-center text-px-13.5 text-muted"
        data-testid="filling"
      >
        Getting your mail…
      </p>
      <div
        v-else-if="appState.mail && !appState.mail.accounts.length && !store.messages.length"
        class="flex flex-col items-center gap-3 px-6 py-12 text-center"
        data-testid="no-accounts"
      >
        <Mail :size="22" class="text-subtle" aria-hidden="true" />
        <p class="max-w-[260px] text-px-13.5 text-pretty text-muted">
          Add your email address to read and send its mail here.
        </p>
        <RouterLink to="/settings/email/accounts" :class="button({ size: 'sm' })">
          Add a mail account
        </RouterLink>
      </div>
      <template v-else>
        <SignInHere v-if="store.folder === 'inbox'" />
        <!-- Each row: py-3 of its own in Compact, more in Comfortable. -->
        <MessageList class="[&_li>a]:py-4 compact:[&_li>a]:py-3" />
      </template>
    </section>

    <section
      :class="[
        'flex min-w-0 flex-1 flex-col',
        paneOpen
          ? 'max-[720px]:absolute max-[720px]:inset-0 max-[720px]:z-10'
          : 'max-[720px]:hidden',
      ]"
      aria-label="Message"
    >
      <SwipeToClose
        v-if="!mailGated"
        :key="paneKey(route)"
        :enabled="swipeCloses"
        @close="router.push(`/mail/${folder}`)"
      >
        <RouterView />
      </SwipeToClose>
    </section>
    <AskDialog />
  </div>
</template>
