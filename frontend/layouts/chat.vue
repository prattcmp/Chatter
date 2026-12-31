<script setup lang="ts">
/**
 * The chat shell, nested in AppLayout: a collapsible list of chats on the
 * left and the current chat (the page) on the right. The app keeps this
 * layout mounted between chats, so it owns the long-lived pieces: the
 * encryption client, the setup/unlock gate and the realtime connection.
 *
 * `defineOptions({ layout: [AppLayout, ChatLayout] })`
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAppState } from '~/lib/app_state'
import { onReselect } from '~/lib/areas'
import { usePageProps } from '~/router'
import { Film, PanelLeftClose, PanelLeftOpen, SquarePen, Lock, Share, X } from '@lucide/vue'
import E2eeGate from '~/components/chat/e2ee_gate.vue'
import { useE2ee } from '~/composables/use_e2ee'
import { useChat } from '~/composables/use_chat'
import { statusOf, useVideoJobs } from '~/composables/use_video_jobs'
import { openChatStream } from '~/composables/use_chat_stream'
import { useDrawerSwipe } from '~/composables/use_drawer_swipe'
import { enablePushNotifications, incomingShare, isIosApp } from '~/lib/native'
import {
  type ChatPageProps,
  chatPhoto,
  chatTitle,
  handOver,
  initialsOf,
  openChatId,
  pendingDraft,
  showChat,
  sidebarCollapsed,
} from '~/lib/chat'
import { photoUrl } from '~/lib/images'
import { button, drawerButton, iconButton, nav } from '~/styles'
import { formatTime } from '~/lib/appearance'

const appState = useAppState()
const pageProps = usePageProps<ChatPageProps>()
const user = computed(() => appState.user!)
const { client, status, error: keysError, offerPasskey, open } = useE2ee()
const { chat, list, failed, start, catchUp, keepNewChat } = useChat()
const videoJobs = useVideoJobs()

/** The newest video of ours on its way in this chat, for its row. */
function sendingVideo(chatId: string) {
  let latest = null
  for (const job of videoJobs.jobs.values()) {
    if (job.kind === 'send' && job.chatId === chatId) latest = job
  }
  return latest
}

/* --------------------------------- Sidebar -------------------------------- */

const COLLAPSED_KEY = 'chatter.sidebar.collapsed'
const collapsed = sidebarCollapsed
const drawerOpen = ref(false)
try {
  collapsed.value = localStorage.getItem(COLLAPSED_KEY) === '1'
} catch {
  // Storage can be unavailable (private mode); default to expanded.
}

/** The phone layout, where the list is a drawer over the chat. */
const isPhone = () => window.matchMedia('(max-width: 720px)').matches

/** The drawer's width on a phone (w-[280px] below). */
const DRAWER_WIDTH = 280

function toggleSidebar() {
  if (isPhone()) {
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

/** Picking the Messages tab while on it: the list of chats, if it's hidden. */
onBeforeUnmount(
  onReselect('messages', () => {
    if (isPhone() ? !drawerOpen.value : collapsed.value) toggleSidebar()
  })
)

/**
 * In the iOS app, a left-to-right swipe across the chat also opens the list.
 * On a phone the drawer follows the finger, and a right-to-left swipe on the
 * drawer or beside it closes it again. Not in browsers: there the same swipe
 * from the edge goes back a page.
 */
const chatShell = ref<HTMLElement | null>(null)
const { offset: swipeOffset } = useDrawerSwipe({
  target: chatShell,
  mode: () => {
    if (!isIosApp()) return null
    if (isPhone()) return drawerOpen.value ? 'close' : 'open'
    return collapsed.value ? 'open' : null
  },
  width: () => DRAWER_WIDTH,
  open: toggleSidebar,
  close: () => {
    drawerOpen.value = false
  },
})

/** Where the drawer is while it's being swiped (phone only), else null. */
const drawerDrag = computed(() =>
  swipeOffset.value !== null && isPhone() ? swipeOffset.value : null
)

const chats = computed(() =>
  list.value.map(({ record, lastAt, unread }) => {
    const people = chat.value!.people(record.chatId)
    const group = chat.value!.group(record.chatId)
    const request = record.request === 'pending'
    // A request shows only who it's from, until it's accepted.
    const photo = request ? null : chatPhoto(people, group)
    return {
      id: record.chatId,
      title: chatTitle(people, request ? null : group?.name),
      photo: (photo && photoUrl(photo)) ?? null,
      lastAt,
      unread,
      request,
    }
  })
)

function openChat(id: string) {
  drawerOpen.value = false
  handOverShare(id)
  showChat(id)
}

async function newChat() {
  drawerOpen.value = false
  handOverShare(null)
  pendingDraft.value = null
  keepNewChat()
  if (openChatId.value) return showChat(null)
  // Already in a new chat: go to the "To:" box, which clearing the draft may
  // have replaced. Wait no longer than this, or iOS won't open the keyboard.
  await nextTick()
  document.querySelector<HTMLInputElement>('[name="recipient"]')?.focus()
}

/* --------------------------------- Sharing -------------------------------- */

/**
 * Shared from another app (iOS share sheet): the list asks which chat it's
 * for, opening the drawer on a phone. The chat's composer then holds it until
 * you send it, so nothing goes out without a last look.
 */
watch(
  incomingShare,
  (share) => {
    if (share && window.matchMedia('(max-width: 720px)').matches) drawerOpen.value = true
    else if (share && collapsed.value) collapsed.value = false
  },
  { immediate: true }
)

/** Gives the share to the chat picked for it (null: a new chat), for when it's open. */
function handOverShare(chatId: string | null) {
  if (!incomingShare.value) return
  handOver(chatId, incomingShare.value)
  incomingShare.value = null
}

function cancelShare() {
  incomingShare.value = null
  drawerOpen.value = false
}

const sharing = computed(() => {
  const share = incomingShare.value
  if (!share) return ''
  if (share.image) return 'a photo'
  if (share.video) return 'a video'
  return /^https?:\/\/\S+$/.test(share.text.trim()) ? 'a link' : 'some text'
})

function timeLabel(iso: string | null) {
  if (!iso) return ''
  const date = new Date(iso)
  const today = new Date()
  return date.toDateString() === today.toDateString()
    ? formatTime(date)
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

/* ------------------------------ Encryption ------------------------------ */

/** If it fails, the gate says why and offers to try again. */
function openKeys() {
  open(user.value).catch((e) => console.warn(e))
}
onMounted(() => {
  if (pageProps.value.chatEnabled) openKeys()
})

const showGate = computed(
  () => pageProps.value.chatEnabled && (status.value !== 'ready' || offerPasskey.value)
)

/** Only "loading" while something is: the keys can wait on the user for good. */
const emptyList = computed(() => {
  if (!pageProps.value.chatEnabled) return ''
  if (chat.value) {
    return 'No chats yet. Add someone by email, phone number or @username at the top to start one.'
  }
  if (status.value === 'new') return 'Your chats will show up here.'
  if (status.value === 'locked' || status.value === 'pin') return 'Your chats are locked.'
  if (failed.value || keysError.value) return "Couldn't load your chats."
  return 'Loading your chats…'
})

function load() {
  if (status.value !== 'ready' || !client.value) return
  start(client.value, user.value.fullName ?? '').catch((e) => console.warn(e))
  // In the iOS app, ask for notifications now: the keys are unlocked, so
  // it's clear what they're for.
  enablePushNotifications().catch((e) => console.warn(e))
}
watch(status, load, { immediate: true })

// Stays open in the other tabs, so new chats show on the Messages tab there too.
if (pageProps.value.chatEnabled) openChatStream(user.value.id, () => catchUp())
</script>

<template>
  <!-- Everything between the app header (60px plus the status bar) and the tabs at the
       bottom of a phone, if there are any (see app.vue). -->
  <div
    ref="chatShell"
    class="relative flex h-[calc(100dvh-60px-env(safe-area-inset-top)-var(--banner-space)-var(--tabs-space))] w-full overflow-hidden"
  >
    <!-- Mobile: tap outside the drawer to close it. -->
    <div
      v-if="drawerOpen || drawerDrag !== null"
      class="fixed inset-0 z-20 bg-black/30 min-[721px]:hidden"
      :style="drawerDrag !== null ? { opacity: drawerDrag / DRAWER_WIDTH } : undefined"
      aria-hidden="true"
      @click="drawerOpen = false"
    />

    <aside
      :class="[
        'flex shrink-0 flex-col border-r border-line bg-card transition-[width,translate] duration-200',
        collapsed ? 'w-0 overflow-hidden border-r-0 min-[721px]:w-0' : 'w-[280px]',
        'max-[720px]:fixed max-[720px]:inset-y-0 max-[720px]:left-0 max-[720px]:z-30 max-[720px]:w-[280px] max-[720px]:border-r',
        // The drawer covers the whole screen height: keep its contents clear of
        // the status bar and home indicator.
        'max-[720px]:pt-[env(safe-area-inset-top)] max-[720px]:pb-[env(safe-area-inset-bottom)]',
        drawerOpen ? 'max-[720px]:translate-x-0' : 'max-[720px]:-translate-x-full',
      ]"
      :style="
        drawerDrag !== null
          ? { translate: `${drawerDrag - DRAWER_WIDTH}px 0`, transitionDuration: '0s' }
          : undefined
      "
      aria-label="Chats"
      data-testid="sidebar"
    >
      <div class="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-line px-3">
        <span class="px-1 text-sm font-semibold">Chats</span>
        <div class="flex gap-1.5">
          <button
            type="button"
            :class="iconButton"
            title="New chat"
            aria-label="New chat"
            @click="newChat"
          >
            <SquarePen :size="16" />
          </button>
          <button
            type="button"
            :class="iconButton"
            data-testid="sidebar-hide"
            title="Hide chats"
            aria-label="Hide chats"
            @click="toggleSidebar"
          >
            <PanelLeftClose :size="16" />
          </button>
        </div>
      </div>

      <div
        v-if="sharing"
        class="flex shrink-0 items-center gap-2 border-b border-line bg-paper px-3 py-2.5 text-px-13"
        role="status"
        data-testid="share-banner"
      >
        <Share :size="14" class="shrink-0 text-muted" aria-hidden="true" />
        <span class="flex-1 text-pretty">Choose a chat to send {{ sharing }} to.</span>
        <button
          type="button"
          :class="[iconButton, 'size-7']"
          title="Don't send it"
          aria-label="Don't send it"
          @click="cancelShare"
        >
          <X :size="14" />
        </button>
      </div>

      <nav class="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2 compact:gap-0.5">
        <p
          v-if="!chats.length && emptyList"
          class="px-2.5 py-6 text-center text-px-13 text-pretty text-muted"
        >
          {{ emptyList }}
        </p>
        <a
          v-for="item in chats"
          :key="item.id"
          :href="`#${item.id}`"
          :aria-current="item.id === openChatId ? 'page' : undefined"
          :class="nav.chatItem"
          data-testid="chat-link"
          @click.prevent="openChat(item.id)"
        >
          <img
            v-if="item.photo"
            :src="item.photo"
            alt=""
            class="size-8 shrink-0 rounded-full object-cover"
            data-testid="chat-photo"
          />
          <span
            v-else
            class="grid size-8 shrink-0 place-items-center rounded-full bg-paper text-px-11 font-semibold text-ink-2"
            aria-hidden="true"
          >
            {{ initialsOf(item.title) }}
          </span>
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="flex items-center justify-between gap-2">
              <span :class="['truncate', item.unread ? 'font-semibold text-ink' : '']">
                {{ item.title }}
              </span>
              <span class="shrink-0 text-px-11.5 font-normal text-subtle">{{
                timeLabel(item.lastAt)
              }}</span>
            </span>
            <span class="flex items-center gap-1 text-px-12 font-normal text-subtle">
              <template v-if="item.request">Message request</template>
              <span
                v-else-if="sendingVideo(item.id)"
                :class="[
                  'flex min-w-0 items-center gap-1 truncate',
                  sendingVideo(item.id)!.stage === 'failed' && 'text-danger',
                ]"
                data-testid="chat-video-status"
              >
                <Film :size="10" class="shrink-0" />
                {{ statusOf(sendingVideo(item.id)!, true) }}
              </span>
              <template v-else><Lock :size="10" /> End-to-end encrypted</template>
              <span
                v-if="item.unread"
                class="ml-auto size-2 rounded-full bg-brand"
                aria-label="Unread"
              />
            </span>
          </span>
        </a>
      </nav>
    </aside>

    <section class="flex min-w-0 flex-1 flex-col bg-paper">
      <!--
        Shown when the sidebar is hidden (desktop) and always on mobile, in the
        room the chat header leaves on its left (pl-16 in pages/chats/show.vue),
        centered in its 56px height. The wrapper is what's positioned: drawerButton
        is `relative`, which beats `absolute` on the same element.
      -->
      <div :class="['absolute top-1.5 left-3 z-10', collapsed ? '' : 'min-[721px]:hidden']">
        <button
          type="button"
          :class="drawerButton"
          data-testid="sidebar-show"
          title="Show chats"
          aria-label="Show chats"
          @click="toggleSidebar"
        >
          <PanelLeftOpen :size="22" />
        </button>
      </div>

      <div v-if="!pageProps.chatEnabled" class="grid flex-1 place-items-center p-6">
        <div class="max-w-[420px] text-center text-sm text-pretty text-muted">
          Chat is between people with accounts, so it needs sign-in turned on. Set
          <code class="font-mono text-ink">AUTH_ENABLED=true</code> and restart the app.
        </div>
      </div>
      <E2eeGate v-else-if="showGate" class="flex-1" @retry="openKeys" />
      <div
        v-else-if="!chat"
        class="grid flex-1 place-items-center p-6 text-center text-sm text-muted"
      >
        <div v-if="failed">
          Couldn't load your chats.
          <button type="button" :class="['mt-4 block', button({ size: 'sm' })]" @click="load">
            Try again
          </button>
        </div>
        <template v-else>Loading your chats…</template>
      </div>
      <slot v-else />
    </section>
  </div>
</template>
